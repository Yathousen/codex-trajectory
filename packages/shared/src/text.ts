import type { JsonObject } from "./types";

const TEXT_SCAN_MULTIPLIER = 4;
const MAX_TEXT_SEARCH_ITEMS = 50;
const MAX_FORMAT_DEPTH = 8;
const MAX_FORMAT_ENTRIES = 400;
const MAX_CONTAINER_ENTRIES = 100;
const MAX_FORMAT_KEY_CHARS = 160;
const MAX_FORMAT_STRING_CHARS = 24_000;
const MAX_FORMAT_TOTAL_STRING_CHARS = 120_000;
const DEFAULT_FORMAT_OUTPUT_CHARS = 180_000;
const MAX_SCHEMA_KEYS = 100;
const FORMAT_CONTROL_CHARACTER = /\p{Cf}/u;

interface FormatBudget {
  entries: number;
  stringChars: number;
  seen: WeakSet<object>;
}

export function asObject(value: unknown): JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as JsonObject
    : {};
}

export function stringValue(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

export function numberValue(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function escapeDisplayControls(value: string): string {
  let result = "";
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    const isUnsafe = codePoint <= 0x08
      || codePoint === 0x0b
      || codePoint === 0x0c
      || (codePoint >= 0x0e && codePoint <= 0x1f)
      || (codePoint >= 0x7f && codePoint <= 0x9f)
      || codePoint === 0x2028
      || codePoint === 0x2029
      || FORMAT_CONTROL_CHARACTER.test(character);
    if (!isUnsafe) {
      result += character;
      continue;
    }
    result += codePoint <= 0xffff
      ? `\\u${codePoint.toString(16).padStart(4, "0")}`
      : `\\u{${codePoint.toString(16)}}`;
  }
  return result;
}

export function cleanInlineText(value: unknown, limit = 220): string {
  if (value === null || value === undefined) return "";
  let text = String(value);
  if (/^data:[^;]+;base64,/i.test(text)) return `[embedded data · ${formatBytes(text.length)}]`;
  const scanLimit = Math.max(limit * TEXT_SCAN_MULTIPLIER, 1_024);
  if (text.length > scanLimit) text = text.slice(0, scanLimit);
  text = text.replace(/data:[^;\s]+;base64,[a-z0-9+/=]+/gi, match => `[embedded data · ${formatBytes(match.length)}]`);
  text = text.replace(/\s+/g, " ").trim();
  text = escapeDisplayControls(text);
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

export function cleanErrorMessage(value: unknown, limit = 600): string {
  const message = value instanceof Error ? value.message : String(value);
  return cleanInlineText(message, limit) || "Unknown error";
}

export function firstText(value: unknown, depth = 0): string {
  if (depth > 5 || value === null || value === undefined) return "";
  if (["string", "number", "boolean"].includes(typeof value)) return cleanInlineText(value);
  if (Array.isArray(value)) {
    for (let index = 0; index < Math.min(value.length, MAX_TEXT_SEARCH_ITEMS); index += 1) {
      const item = value[index];
      const text = firstText(item, depth + 1);
      if (text) return text;
    }
    return "";
  }
  if (typeof value !== "object") return "";

  const object = value as JsonObject;
  const preferred = ["text", "message", "output_text", "input_text", "summary", "content", "command", "description", "input", "output"];
  for (const key of preferred) {
    if (!Object.prototype.hasOwnProperty.call(object, key)) continue;
    const text = firstText(object[key], depth + 1);
    if (text) return text;
  }
  return "";
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const exponent = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / 1024 ** exponent;
  return `${value >= 100 || exponent === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[exponent]}`;
}

export function formatTokenCount(tokens: number): string {
  return Math.max(0, Math.round(tokens)).toLocaleString();
}

export function formatDuration(milliseconds: number | null): string {
  if (milliseconds === null) return "—";
  if (milliseconds < 1) return "<1 ms";
  if (milliseconds < 1000) return `${Math.round(milliseconds)} ms`;
  if (milliseconds < 60_000) return `${(milliseconds / 1000).toFixed(milliseconds < 10_000 ? 2 : 1)} s`;
  return `${(milliseconds / 60_000).toFixed(1)} min`;
}

export function formatTimestamp(timestamp: string | null): string {
  if (!timestamp) return "No timestamp";
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return escapeDisplayControls(timestamp);
  return `${date.toLocaleDateString([], { month: "short", day: "2-digit" })} ${date.toLocaleTimeString([], { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" })}.${String(date.getMilliseconds()).padStart(3, "0")}`;
}

function boundedString(value: string, budget: FormatBudget): string {
  const remaining = Math.max(0, MAX_FORMAT_TOTAL_STRING_CHARS - budget.stringChars);
  const retained = Math.min(value.length, MAX_FORMAT_STRING_CHARS, remaining);
  budget.stringChars += retained;
  if (retained === value.length) return escapeDisplayControls(value);
  if (retained === 0) return `[text omitted · ${formatBytes(value.length)}]`;
  return `${escapeDisplayControls(value.slice(0, retained))}… [${formatBytes(value.length - retained)} omitted]`;
}

function displayKey(key: string): string {
  const safeKey = escapeDisplayControls(key);
  return safeKey.length <= MAX_FORMAT_KEY_CHARS
    ? safeKey
    : `${safeKey.slice(0, MAX_FORMAT_KEY_CHARS - 1)}…`;
}

function boundedDisplayValue(value: unknown, key: string, budget: FormatBudget, depth: number): unknown {
  if (value === null || typeof value === "boolean" || typeof value === "number") return value;
  if (typeof value === "string") {
    if (key === "encrypted_content") return `[encrypted content · ${formatBytes(value.length)}]`;
    if (/^data:[^;]+;base64,/i.test(value)) return `[embedded data · ${formatBytes(value.length)}]`;
    return boundedString(value, budget);
  }
  if (typeof value === "bigint") return `${value}n`;
  if (value === undefined) return "[undefined]";
  if (typeof value !== "object") return `[${typeof value}]`;
  if (depth >= MAX_FORMAT_DEPTH) return "[depth limit reached]";
  if (budget.seen.has(value)) return "[circular or repeated reference]";

  budget.seen.add(value);
  if (Array.isArray(value)) {
    const result: unknown[] = [];
    const itemLimit = Math.min(value.length, MAX_CONTAINER_ENTRIES, MAX_FORMAT_ENTRIES - budget.entries);
    for (let index = 0; index < itemLimit; index += 1) {
      budget.entries += 1;
      try {
        result.push(boundedDisplayValue(value[index], String(index), budget, depth + 1));
      } catch {
        result.push("[unable to read item]");
      }
    }
    if (itemLimit < value.length) result.push(`[${value.length - itemLimit} items omitted]`);
    return result;
  }

  const result: JsonObject = Object.create(null) as JsonObject;
  let propertyCount = 0;
  for (const originalKey in value) {
    if (!Object.prototype.hasOwnProperty.call(value, originalKey)) continue;
    if (propertyCount >= MAX_CONTAINER_ENTRIES || budget.entries >= MAX_FORMAT_ENTRIES) {
      result.__truncated__ = "Additional properties omitted by display budget";
      break;
    }

    budget.entries += 1;
    propertyCount += 1;
    const baseKey = displayKey(originalKey);
    let resultKey = baseKey;
    while (Object.prototype.hasOwnProperty.call(result, resultKey)) resultKey = `${baseKey}#${propertyCount}`;
    try {
      result[resultKey] = boundedDisplayValue((value as JsonObject)[originalKey], originalKey, budget, depth + 1);
    } catch {
      result[resultKey] = "[unable to read property]";
    }
  }
  return result;
}

function limitFormattedOutput(value: string, outputLimit: number): string {
  if (value.length <= outputLimit) return value;
  const marker = "\n… output limit reached";
  return `${value.slice(0, Math.max(0, outputLimit - marker.length))}${marker}`.slice(0, outputLimit);
}

export function displayJson(value: unknown, outputLimit = DEFAULT_FORMAT_OUTPUT_CHARS): string {
  if (value === undefined) return "Not available";
  const safeOutputLimit = Number.isSafeInteger(outputLimit) && outputLimit > 0
    ? outputLimit
    : DEFAULT_FORMAT_OUTPUT_CHARS;
  let normalized: unknown = value;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if ((trimmed.startsWith("{") || trimmed.startsWith("[")) && trimmed.length < 2_000_000) {
      try {
        normalized = JSON.parse(trimmed) as unknown;
      } catch {
        const budget: FormatBudget = { entries: 0, stringChars: 0, seen: new WeakSet() };
        return limitFormattedOutput(boundedString(value, budget), safeOutputLimit);
      }
    } else {
      const budget: FormatBudget = { entries: 0, stringChars: 0, seen: new WeakSet() };
      return limitFormattedOutput(boundedString(value, budget), safeOutputLimit);
    }
  }

  try {
    const budget: FormatBudget = { entries: 0, stringChars: 0, seen: new WeakSet() };
    const formatted = JSON.stringify(boundedDisplayValue(normalized, "", budget, 0), null, 2);
    return limitFormattedOutput(formatted ?? "Not available", safeOutputLimit);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return `[unable to format record: ${escapeDisplayControls(message)}]`;
  }
}

export function schemaSummary(value: unknown): unknown {
  if (value === null) return "null";
  if (Array.isArray(value)) {
    return {
      type: "array",
      length: value.length,
      itemTypes: [...new Set(value.slice(0, 50).map(item => item === null ? "null" : Array.isArray(item) ? "array" : typeof item))],
    };
  }
  if (typeof value !== "object") return typeof value;
  const summary: JsonObject = Object.create(null) as JsonObject;
  let keyCount = 0;
  for (const key in value) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
    if (keyCount >= MAX_SCHEMA_KEYS) {
      summary.__truncated__ = "Additional keys omitted by schema budget";
      break;
    }
    const item = (value as JsonObject)[key];
    summary[displayKey(key)] = item === null ? "null" : Array.isArray(item) ? `array(${item.length})` : typeof item;
    keyCount += 1;
  }
  return summary;
}
