import { asObject, cleanInlineText, firstText, numberValue, stringValue } from "./text";
import { readTokenUsage } from "./token-usage";
import type { ByteRange, RawCodexRecord, TrajectoryEvent, TrajectoryKind, TrajectoryLane } from "./types";

interface Classification {
  kind: TrajectoryKind;
  lane: TrajectoryLane;
  label: string;
  title: string;
  preview: string;
  isCall?: boolean;
  isOutput?: boolean;
}

const MAX_TOOL_SCAN_CHARS = 4_096;
const MAX_TOOL_NAME_CHARS = 80;
const MAX_TYPE_CHARS = 120;
const MAX_IDENTIFIER_CHARS = 512;
const MAX_TIMESTAMP_CHARS = 128;
const MAX_TITLE_CHARS = 160;
const MAX_PREVIEW_CHARS = 220;

function boundedProtocolString(value: unknown, maxChars: number): string | null {
  const text = stringValue(value);
  return text !== null && text.length <= maxChars ? text : null;
}

function boundedDisplayString(value: unknown, maxChars: number): string | null {
  const text = cleanInlineText(value, maxChars);
  return text || null;
}

function detectTool(value: unknown, fallback: string): { title: string; subtool: boolean } {
  const text = (typeof value === "string" ? value : firstText(value)).slice(0, MAX_TOOL_SCAN_CHARS);
  if (/exec_command/.test(text)) return { title: "Bash / terminal command", subtool: false };
  if (/apply_patch/.test(text)) return { title: "Apply patch", subtool: false };
  if (/web__run/.test(text)) return { title: "Web request", subtool: false };
  if (/read_thread/.test(text)) return { title: "Read Codex task", subtool: false };
  const nested: string[] = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(/tools\.([a-zA-Z0-9_]+)/g)) {
    const name = cleanInlineText(match[1], MAX_TOOL_NAME_CHARS);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    nested.push(name);
    if (nested.length === 2) break;
  }
  if (nested.length) return { title: `Nested tools · ${nested.join(", ")}`, subtool: true };
  return { title: `Tool call · ${cleanInlineText(fallback, MAX_TOOL_NAME_CHARS) || "tool"}`, subtool: false };
}

function classifyResponseItem(payload: Record<string, unknown>, subtype: string): Classification {
  if (subtype === "message") {
    const role = boundedProtocolString(payload.role, MAX_TYPE_CHARS);
    if (role === "user") {
      return { kind: "user", lane: "user", label: "USER", title: "User message", preview: firstText(payload.content) || "User input" };
    }
    if (role === "assistant") {
      const final = payload.phase === "final_answer";
      return { kind: "assistant", lane: "assistant", label: final ? "FINAL" : "ASSISTANT", title: final ? "Final response" : "Assistant message", preview: firstText(payload.content) || "Assistant response" };
    }
  }

  if (subtype === "reasoning") {
    return { kind: "assistant", lane: "assistant", label: "THINKING", title: "Reasoning record", preview: firstText(payload.summary) || "Encrypted or unsummarized reasoning" };
  }

  if (subtype === "custom_tool_call" || subtype === "function_call") {
    const detected = detectTool(
      payload.input ?? payload.arguments,
      boundedDisplayString(payload.name, MAX_TOOL_NAME_CHARS) ?? "tool",
    );
    return {
      kind: detected.subtool ? "subtool" : "tool",
      lane: "tools",
      label: detected.subtool ? "SUBTOOL" : "TOOL",
      title: detected.title,
      preview: firstText(payload.input ?? payload.arguments) || boundedDisplayString(payload.name, MAX_TOOL_NAME_CHARS) || "Tool invocation",
      isCall: true,
    };
  }

  if (subtype === "custom_tool_call_output" || subtype === "function_call_output") {
    return { kind: "subtool", lane: "tools", label: "RESULT", title: "Tool result", preview: firstText(payload.output) || "Returned output is available", isOutput: true };
  }

  return { kind: "system", lane: "assistant", label: "ITEM", title: subtype || "Response item", preview: firstText(payload) || "Persisted response item" };
}

function classifyEventMessage(payload: Record<string, unknown>, subtype: string): Classification {
  switch (subtype) {
    case "user_message":
      return { kind: "user", lane: "user", label: "USER", title: "User input event", preview: firstText(payload.message ?? payload) || "User input" };
    case "agent_reasoning":
      return { kind: "assistant", lane: "assistant", label: "THINKING", title: "Reasoning update", preview: firstText(payload.text) || "Reasoning update" };
    case "agent_message": {
      const final = payload.phase === "final_answer";
      return { kind: "assistant", lane: "assistant", label: final ? "FINAL" : "ASSISTANT", title: final ? "Final answer event" : "Assistant output event", preview: firstText(payload.message) || "Assistant output" };
    }
    case "mcp_tool_call_end": {
      const invocation = asObject(payload.invocation);
      const failed = "Err" in asObject(payload.result);
      return {
        kind: "tool",
        lane: "tools",
        label: failed ? "ERROR" : "MCP TOOL",
        title: `MCP · ${boundedDisplayString(invocation.server, MAX_TOOL_NAME_CHARS) ?? "server"}.${boundedDisplayString(invocation.tool, MAX_TOOL_NAME_CHARS) ?? "tool"}`,
        preview: firstText(invocation.arguments) || "Tool completed",
        isCall: true,
      };
    }
    case "patch_apply_end":
      return { kind: "tool", lane: "tools", label: payload.success === false ? "ERROR" : "PATCH", title: payload.success === false ? "Patch failed" : "Patch applied", preview: firstText(payload.stderr ?? payload.stdout) || "Patch result" };
    case "task_started":
      return {
        kind: "system",
        lane: "assistant",
        label: "TURN",
        title: "Turn started",
        preview: boundedDisplayString(payload.turn_id, MAX_IDENTIFIER_CHARS)
          ? `Turn ${boundedDisplayString(payload.turn_id, MAX_IDENTIFIER_CHARS)}`
          : "Task processing started",
      };
    case "task_complete":
    case "item_completed":
      return { kind: "system", lane: "assistant", label: "TURN", title: "Turn completed", preview: firstText(payload.last_agent_message ?? payload) || "Task processing completed" };
    case "context_compacted":
      return { kind: "compacted", lane: "assistant", label: "COMPACTED", title: "Context compacted", preview: firstText(payload) || "Conversation history was compacted" };
    case "token_count":
      return { kind: "system", lane: "assistant", label: "USAGE", title: "Token usage", preview: "Usage and rate-limit snapshot" };
    case "thread_settings_applied":
      return { kind: "system", lane: "assistant", label: "SETTINGS", title: "Thread settings", preview: firstText(payload) || "Runtime settings snapshot" };
    default:
      return { kind: "system", lane: "assistant", label: "EVENT", title: subtype || "Runtime event", preview: firstText(payload) || "Runtime event" };
  }
}

export function classifyCodexRecord(record: RawCodexRecord, ref: ByteRange, parseError = false): TrajectoryEvent {
  const payload = asObject(record.payload);
  const topType = boundedProtocolString(record.type, MAX_TYPE_CHARS) ?? "unknown";
  const subtype = boundedProtocolString(payload.type, MAX_TYPE_CHARS) ?? topType;
  const timestamp = boundedProtocolString(record.timestamp, MAX_TIMESTAMP_CHARS)
    ?? boundedProtocolString(payload.timestamp, MAX_TIMESTAMP_CHARS);
  const time = timestamp ? Date.parse(timestamp) : Number.NaN;

  let classification: Classification;
  if (topType === "response_item") classification = classifyResponseItem(payload, subtype);
  else if (topType === "event_msg") classification = classifyEventMessage(payload, subtype);
  else if (topType === "turn_context") classification = { kind: "context", lane: "assistant", label: "CONTEXT", title: "Turn context", preview: [payload.model, payload.effort, payload.cwd].map(value => firstText(value)).filter(Boolean).join(" · ") || "Turn execution context" };
  else if (topType === "session_meta") classification = { kind: "system", lane: "assistant", label: "SESSION", title: "Session metadata", preview: [payload.cwd, payload.model_provider, payload.cli_version].map(value => firstText(value)).filter(Boolean).join(" · ") || "Session configuration" };
  else if (topType === "compacted") classification = { kind: "compacted", lane: "assistant", label: "COMPACTED", title: "Compacted history window", preview: firstText(payload.message ?? payload) || "Replacement history stored" };
  else if (topType === "world_state") classification = { kind: "context", lane: "assistant", label: "STATE", title: "World state", preview: payload.full ? "Full state snapshot" : "Incremental state update" };
  else classification = { kind: "system", lane: "assistant", label: parseError ? "PARSE ERROR" : "SYSTEM", title: cleanInlineText(subtype, 120) || "Unknown record", preview: firstText(payload) || "Persisted rollout record" };

  const callId = boundedProtocolString(payload.call_id, MAX_IDENTIFIER_CHARS);
  const turnId = boundedProtocolString(payload.turn_id, MAX_IDENTIFIER_CHARS);
  const explicitDuration = numberValue(payload.duration_ms) ?? numberValue(payload.duration);
  const usageInfo = asObject(payload.info);
  const incrementalTokenUsage = subtype === "token_count"
    ? readTokenUsage(usageInfo.last_token_usage)
    : null;
  const totalTokenUsage = subtype === "token_count"
    ? readTokenUsage(usageInfo.total_token_usage)
    : null;
  const turnBoundary = subtype === "task_started" ? "start" : subtype === "task_complete" ? "end" : null;
  const title = cleanInlineText(classification.title, MAX_TITLE_CHARS) || "Unknown record";
  const preview = cleanInlineText(
    classification.preview || "No short preview available",
    MAX_PREVIEW_CHARS,
  );
  const label = cleanInlineText(classification.label, MAX_TYPE_CHARS) || "SYSTEM";
  const displayTopType = cleanInlineText(topType, MAX_TYPE_CHARS) || "unknown";
  const displaySubtype = cleanInlineText(subtype, MAX_TYPE_CHARS) || displayTopType;

  return {
    id: `event-${ref.start}`,
    ref,
    timestamp,
    timeMs: Number.isFinite(time) ? time : null,
    topType: displayTopType,
    subtype: displaySubtype,
    kind: classification.kind,
    lane: classification.lane,
    label,
    title,
    preview,
    searchText: `${label} ${title} ${preview}`.toLowerCase(),
    callId,
    turnId,
    turnBoundary,
    status: boundedDisplayString(payload.status, MAX_TYPE_CHARS),
    isCall: classification.isCall === true,
    isOutput: classification.isOutput === true,
    explicitDurationMs: explicitDuration,
    incrementalTokenUsage,
    totalTokenUsage,
    parseError,
  };
}
