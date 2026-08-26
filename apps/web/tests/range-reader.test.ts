import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { GET as readinessGet } from "../src/app/api/ready/route";
import { GET as threadDataGet, HEAD as threadDataHead } from "../src/app/api/thread-data/route";
import { BROWSER_CAPABILITY_HEADER } from "@codex-trajectory/shared/browser-capability";
import { classifyCodexRecord } from "@codex-trajectory/shared/classify";
import {
  chronologicalOlderPage,
  CodexRangeReader,
  DEFAULT_PAGE_SIZE,
  fetchRecord,
  fetchSourceMetadata,
} from "@codex-trajectory/shared/range-reader";
import { recordInputValue, recordOutputValue } from "@codex-trajectory/shared/record-details";
import {
  cleanErrorMessage,
  cleanInlineText,
  displayJson,
  escapeDisplayControls,
  formatTimestamp,
  schemaSummary,
} from "@codex-trajectory/shared/text";
import { latestTokenUsageSummary } from "@codex-trajectory/shared/token-usage";
import { deriveDisplayEvents, mergeTrajectoryEventWindow } from "@codex-trajectory/shared/trajectory-model";
import type { TrajectoryEvent } from "@codex-trajectory/shared/types";
import { resetRolloutSourceForTests } from "../src/server/rollout-source";
import {
  LAUNCH_READY_HEADER,
  LAUNCH_READY_TOKEN_ENV,
  UI_HOST_ENV,
  createOneTimeBrowserHandoff,
  createUiHostname,
  isLaunchToken,
  isUiHostname,
  resolveDesktopOpener,
  resolveLaunchSecrets,
  resolveRolloutConfig,
  sanitizedOpenerEnvironment,
  selectUiPort,
} from "../../../packages/launcher/src/local-launch-security.mjs";

const REPOSITORY_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const requireFromViewer = createRequire(new URL("../package.json", import.meta.url));
const NEXT_CLI_ENTRYPOINT = requireFromViewer.resolve("next/dist/bin/next");

const BROWSER_TOKEN = "browser-test-token-0123456789abcdef";
const READY_TOKEN = "ready-test-token-0123456789abcdef";
const UI_PORT = 3210;
const UI_HOST = "codex-0123456789abcdef0123456789abcdef.localhost";
const nativeFetch = globalThis.fetch;
const originalEnvironment = {
  browserToken: process.env.CODEX_TRAJECTORY_BROWSER_TOKEN,
  readyToken: process.env.CODEX_TRAJECTORY_READY_TOKEN,
  rolloutPath: process.env.CODEX_ROLLOUT_PATH,
  uiPort: process.env.CODEX_TRAJECTORY_UI_PORT,
  uiHost: process.env.CODEX_TRAJECTORY_UI_HOST,
};
const temporaryDirectories: string[] = [];

beforeEach(() => {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const inputUrl = input instanceof Request ? input.url : input.toString();
    const url = new URL(inputUrl, `http://${UI_HOST}:${UI_PORT}`);
    if (url.pathname !== "/api/thread-data") return nativeFetch(input, init);

    const headers = new Headers(input instanceof Request ? input.headers : undefined);
    for (const [name, value] of new Headers(init?.headers)) headers.set(name, value);
    headers.set("Host", `${UI_HOST}:${UI_PORT}`);
    headers.set("Origin", `http://${UI_HOST}:${UI_PORT}`);
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    const request = new NextRequest(url, { headers, method });
    return method === "HEAD" ? threadDataHead(request) : threadDataGet(request);
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = nativeFetch;
  resetRolloutSourceForTests();
  restoreEnvironment("CODEX_TRAJECTORY_BROWSER_TOKEN", originalEnvironment.browserToken);
  restoreEnvironment("CODEX_TRAJECTORY_READY_TOKEN", originalEnvironment.readyToken);
  restoreEnvironment("CODEX_ROLLOUT_PATH", originalEnvironment.rolloutPath);
  restoreEnvironment("CODEX_TRAJECTORY_UI_PORT", originalEnvironment.uiPort);
  restoreEnvironment(UI_HOST_ENV, originalEnvironment.uiHost);
  for (const directory of temporaryDirectories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function restoreEnvironment(name: string, value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

function createTemporaryRollout(contents: string) {
  const directory = mkdtempSync(join(tmpdir(), "codex-range-reader-test-"));
  const rolloutPath = join(directory, "rollout.jsonl");
  writeFileSync(rolloutPath, contents);
  temporaryDirectories.push(directory);
  return rolloutPath;
}

function configureRoute(rolloutPath: string) {
  process.env.CODEX_ROLLOUT_PATH = rolloutPath;
  process.env.CODEX_TRAJECTORY_BROWSER_TOKEN = BROWSER_TOKEN;
  process.env.CODEX_TRAJECTORY_UI_PORT = String(UI_PORT);
  process.env[UI_HOST_ENV] = UI_HOST;
  return { endpoint: `http://${UI_HOST}:${UI_PORT}/api/thread-data` };
}

function userRecord(index: number, padding = "") {
  return JSON.stringify({
    timestamp: new Date(Date.UTC(2026, 7, 1, 12, 0, index)).toISOString(),
    type: "event_msg",
    payload: { type: "user_message", message: `Synthetic message ${index} ${padding}` },
  });
}

async function sourceMetadata(endpoint: string) {
  return fetchSourceMetadata(BROWSER_TOKEN, endpoint);
}

function readerOptions(options: Omit<ConstructorParameters<typeof CodexRangeReader>[1], "browserCapability"> = {}) {
  return { browserCapability: BROWSER_TOKEN, ...options };
}

describe("CodexRangeReader", () => {
  test("loads newest records first across a chunk boundary", async () => {
    const lines = Array.from({ length: 130 }, (_, index) => userRecord(index, "x".repeat(3_200)));
    const contents = `${lines.join("\n")}\n`;
    expect(Buffer.byteLength(contents)).toBeGreaterThan(384 * 1024);
    const { endpoint } = configureRoute(createTemporaryRollout(contents));
    const reader = new CodexRangeReader(await sourceMetadata(endpoint), readerOptions());

    const events = [];
    while (reader.hasOlder) events.push(...await reader.readOlderPage(17));

    expect(events).toHaveLength(lines.length);
    expect(events[0]?.preview).toContain("Synthetic message 129");
    expect(events.at(-1)?.preview).toContain("Synthetic message 0");
    expect(new Set(events.map(event => event.ref.start)).size).toBe(lines.length);
  });

  test("merges older pages chronologically without mutating reverse-reader results", async () => {
    const lines = Array.from({ length: 165 }, (_, index) => userRecord(index));
    const { endpoint } = configureRoute(createTemporaryRollout(`${lines.join("\n")}\n`));
    const reader = new CodexRangeReader(await sourceMetadata(endpoint), readerOptions());
    let events: TrajectoryEvent[] = [];

    while (reader.hasOlder) {
      const newestFirstPage = await reader.readOlderPage(DEFAULT_PAGE_SIZE);
      const originalOrder = newestFirstPage.map(event => event.id);
      const chronologicalPage = chronologicalOlderPage(newestFirstPage);
      const currentEvents = events;
      const update = () => mergeTrajectoryEventWindow(
        currentEvents,
        chronologicalPage,
        "prepend",
      );

      expect(update()).toEqual(update());
      expect(newestFirstPage.map(event => event.id)).toEqual(originalOrder);
      events = update();
    }

    expect(events).toHaveLength(lines.length);
    for (const [index, event] of events.entries()) {
      expect(event.preview).toContain(`Synthetic message ${index}`);
    }
  });

  test("holds an appended partial line until its newline arrives", async () => {
    const firstLine = userRecord(0);
    const rolloutPath = createTemporaryRollout(`${firstLine}\n`);
    const { endpoint } = configureRoute(rolloutPath);
    const reader = new CodexRangeReader(await sourceMetadata(endpoint), readerOptions());
    const nextLine = userRecord(1);
    const splitAt = Math.floor(nextLine.length / 2);

    appendFileSync(rolloutPath, nextLine.slice(0, splitAt));
    expect(await reader.readAppended(statSync(rolloutPath).size)).toEqual([]);

    appendFileSync(rolloutPath, `${nextLine.slice(splitAt)}\n`);
    const appended = await reader.readAppended(statSync(rolloutPath).size);
    expect(appended).toHaveLength(1);
    expect(appended[0]?.preview).toContain("Synthetic message 1");
  });

  test("replaces a partial initial EOF record after its remainder is appended", async () => {
    const firstLine = userRecord(0);
    const nextLine = userRecord(1);
    const splitAt = Math.floor(nextLine.length / 2);
    const prefix = `${firstLine}\n${nextLine.slice(0, splitAt)}`;
    const rolloutPath = createTemporaryRollout(prefix);
    const { endpoint } = configureRoute(rolloutPath);
    const reader = new CodexRangeReader(await sourceMetadata(endpoint), readerOptions());

    const initial = (await reader.readOlderPage(10)).reverse();
    const provisional = initial.at(-1);
    expect(provisional?.parseError).toBe(true);

    appendFileSync(rolloutPath, `${nextLine.slice(splitAt)}\n`);
    const appended = await reader.readAppended(statSync(rolloutPath).size);
    expect(appended).toHaveLength(1);
    expect(appended[0]?.id).toBe(provisional?.id);
    expect(appended[0]?.parseError).toBe(false);
    expect(appended[0]?.preview).toContain("Synthetic message 1");

    const merged = mergeTrajectoryEventWindow(initial, appended, "append");
    expect(merged.filter(event => event.id === provisional?.id)).toHaveLength(1);
    expect(merged.at(-1)?.parseError).toBe(false);
  });

  test("does not let delayed initial-tail discovery overwrite advanced append state", async () => {
    const firstLine = userRecord(0);
    const oversizedPartial = userRecord(1, "x".repeat(2_048));
    const rolloutPath = createTemporaryRollout(`${firstLine}\n${oversizedPartial}`);
    const { endpoint } = configureRoute(rolloutPath);
    const reader = new CodexRangeReader(
      await sourceMetadata(endpoint),
      readerOptions({ maxRecordBytes: 512, maxPageBytes: 1_024, maxPageScanBytes: 512 }),
    );

    expect(await reader.readOlderPage(10)).toEqual([]);
    appendFileSync(rolloutPath, "\n");
    expect(await reader.readAppended(statSync(rolloutPath).size)).toEqual([]);

    while (reader.hasOlder) await reader.readOlderPage(10);

    const validStart = statSync(rolloutPath).size;
    appendFileSync(rolloutPath, `${userRecord(2)}\n`);
    const appended = await reader.readAppended(statSync(rolloutPath).size);

    expect(appended).toHaveLength(1);
    expect(appended[0]?.ref.start).toBe(validStart);
    expect(appended[0]?.parseError).toBe(false);
    expect(appended[0]?.preview).toContain("Synthetic message 2");
  });

  test("assembles a record larger than the server range limit", async () => {
    const message = "z".repeat(1024 * 1024 + 2_000);
    const line = userRecord(0, message);
    const { endpoint } = configureRoute(createTemporaryRollout(`${line}\n`));

    const recordBytes = Buffer.byteLength(line);
    const record = await fetchRecord(BROWSER_TOKEN, endpoint, { start: 0, end: recordBytes }, recordBytes);
    const payload = record.payload as { message: string };
    expect(payload.message.endsWith(message)).toBe(true);
  });

  test("bounds oversized records while continuing to load older valid records", async () => {
    const oldLine = userRecord(0);
    const oversizedLine = userRecord(1, "x".repeat(4_096));
    const newLine = userRecord(2);
    const { endpoint } = configureRoute(createTemporaryRollout(`${oldLine}\n${oversizedLine}\n${newLine}\n`));
    const reader = new CodexRangeReader(
      await sourceMetadata(endpoint),
      readerOptions({ maxRecordBytes: 512 }),
    );

    const events = [];
    while (reader.hasOlder) events.push(...await reader.readOlderPage(2));

    expect(events).toHaveLength(3);
    expect(events[0]?.preview).toContain("Synthetic message 2");
    expect(events[1]?.parseError).toBe(true);
    expect(events[1]?.preview).toContain("512 byte limit");
    expect(events[2]?.preview).toContain("Synthetic message 0");
  });

  test("turns a newline-free oversized file into one bounded placeholder", async () => {
    const oversizedLine = userRecord(0, "x".repeat(4_096));
    const { endpoint } = configureRoute(createTemporaryRollout(oversizedLine));
    const reader = new CodexRangeReader(
      await sourceMetadata(endpoint),
      readerOptions({ maxRecordBytes: 512, maxPageBytes: 1_024, maxPageScanBytes: 1_024 }),
    );

    const firstPage = await reader.readOlderPage(10);
    expect(firstPage).toEqual([]);
    expect(reader.bytesReadFromInitialTail).toBe(1_024);

    const events = [];
    while (reader.hasOlder) events.push(...await reader.readOlderPage(10));
    expect(events).toHaveLength(1);
    expect(events[0]?.parseError).toBe(true);
    expect(events[0]?.preview).toContain("512 byte limit");
    expect(reader.hasOlder).toBe(false);
  });

  test("discards an oversized appended line and resumes at the next newline", async () => {
    const rolloutPath = createTemporaryRollout(`${userRecord(0)}\n`);
    const { endpoint } = configureRoute(rolloutPath);
    const reader = new CodexRangeReader(
      await sourceMetadata(endpoint),
      readerOptions({ maxRecordBytes: 512 }),
    );

    appendFileSync(rolloutPath, userRecord(1, "x".repeat(4_096)));
    expect(await reader.readAppended(statSync(rolloutPath).size)).toEqual([]);

    appendFileSync(rolloutPath, `\n${userRecord(2)}\n`);
    const events = await reader.readAppended(statSync(rolloutPath).size);
    expect(events).toHaveLength(2);
    expect(events[0]?.parseError).toBe(true);
    expect(events[0]?.preview).toContain("512 byte limit");
    expect(events[1]?.preview).toContain("Synthetic message 2");
  });

  test("rejects an oversized detail fetch before issuing a range request", async () => {
    await expect(fetchRecord(
      BROWSER_TOKEN,
      "http://127.0.0.1:1/thread-data",
      { start: 0, end: 513 },
      512,
    )).rejects.toThrow("512 byte limit");
  });

  test("bounds deeply nested and broad record formatting", () => {
    const deep: Record<string, unknown> = {};
    let cursor = deep;
    for (let depth = 0; depth < 30; depth += 1) {
      const child: Record<string, unknown> = {};
      cursor.child = child;
      cursor = child;
    }
    const broad = Object.fromEntries(Array.from(
      { length: 1_000 },
      (_, index) => [`key-${index}`, "x".repeat(1_000)],
    ));

    const formatted = displayJson({ deep, broad }, 2_000);
    expect(formatted.length).toBeLessThanOrEqual(2_000);
    expect(formatted).toContain("depth limit reached");
    expect(formatted).toContain("output limit reached");

    const schema = schemaSummary(broad) as Record<string, unknown>;
    expect(Object.keys(schema).length).toBeLessThanOrEqual(101);
    expect(schema.__truncated__).toBe("Additional keys omitted by schema budget");
  });

  test("renders unsafe Unicode controls as visible text", () => {
    const inline = cleanInlineText("safe\u202ename\u001b");
    const formatted = displayJson({ "key\u2066": "value\u202e" });
    const classified = classifyCodexRecord({
      type: "event_msg",
      payload: { type: "crafted\u202esubtype" },
    }, { start: 0, end: 1 });

    expect(inline).toContain("\\u202e");
    expect(inline).toContain("\\u001b");
    expect(formatted).toContain("\\\\u2066");
    expect(formatted).toContain("\\\\u202e");
    expect(formatTimestamp("invalid\u202e")).toBe("invalid\\u202e");
    expect(escapeDisplayControls("line\n\tindent")).toBe("line\n\tindent");
    expect(inline).not.toContain("\u202e");
    expect(inline).not.toContain("\u001b");
    expect(formatted).not.toContain("\u2066");
    expect(formatted).not.toContain("\u202e");
    expect(classified.subtype).toBe("crafted\\u202esubtype");
    expect(classified.subtype).not.toContain("\u202e");
    expect(cleanErrorMessage(new SyntaxError("Unexpected token \u202e after value")))
      .toBe("Unexpected token \\u202e after value");
  });

  test("bounds each reverse page by aggregate record bytes", async () => {
    const lines = Array.from({ length: 4 }, (_, index) => userRecord(index, "x".repeat(300)));
    const { endpoint } = configureRoute(createTemporaryRollout(`${lines.join("\n")}\n`));
    const reader = new CodexRangeReader(
      await sourceMetadata(endpoint),
      readerOptions({ maxRecordBytes: 512, maxPageBytes: 600, maxPageScanBytes: 4_096 }),
    );

    const first = await reader.readOlderPage(80);
    const second = await reader.readOlderPage(80);

    expect(first).toHaveLength(1);
    expect(second).toHaveLength(1);
    expect(first[0]?.preview).toContain("Synthetic message 3");
    expect(second[0]?.preview).toContain("Synthetic message 2");
  });

  test("bounds append batches by bytes and record count", async () => {
    const rolloutPath = createTemporaryRollout(`${userRecord(0)}\n`);
    const { endpoint } = configureRoute(rolloutPath);
    const reader = new CodexRangeReader(
      await sourceMetadata(endpoint),
      readerOptions({ maxAppendBytes: 512, maxAppendRecords: 2 }),
    );
    const appendedLines = Array.from({ length: 5 }, (_, index) => userRecord(index + 1, "x".repeat(160)));
    appendFileSync(rolloutPath, `${appendedLines.join("\n")}\n`);
    const currentSize = statSync(rolloutPath).size;

    const batches = [];
    while (reader.knownTailOffset < currentSize) {
      const previousOffset = reader.knownTailOffset;
      const batch = await reader.readAppended(currentSize);
      expect(reader.knownTailOffset - previousOffset).toBeLessThanOrEqual(512);
      expect(batch.length).toBeLessThanOrEqual(2);
      batches.push(...batch);
    }

    expect(batches).toHaveLength(5);
  });

  test("keeps the retained trajectory event window bounded in either direction", async () => {
    const lines = Array.from({ length: 5 }, (_, index) => userRecord(index));
    const { endpoint } = configureRoute(createTemporaryRollout(`${lines.join("\n")}\n`));
    const reader = new CodexRangeReader(await sourceMetadata(endpoint), readerOptions());
    const chronological = (await reader.readOlderPage(5)).reverse();

    const appended = mergeTrajectoryEventWindow(chronological.slice(0, 3), chronological.slice(3), "append", 3);
    expect(appended.map(event => event.preview)).toEqual([
      expect.stringContaining("Synthetic message 2"),
      expect.stringContaining("Synthetic message 3"),
      expect.stringContaining("Synthetic message 4"),
    ]);

    const prepended = mergeTrajectoryEventWindow(chronological.slice(2), chronological.slice(0, 2), "prepend", 3);
    expect(prepended.map(event => event.preview)).toEqual([
      expect.stringContaining("Synthetic message 0"),
      expect.stringContaining("Synthetic message 1"),
      expect.stringContaining("Synthetic message 2"),
    ]);
  });

  test("bounds tool-name discovery and retained linkage metadata", () => {
    const repeatedTools = Array.from({ length: 100_000 }, (_, index) => `tools.tool_${index}`).join(" ");
    const event = classifyCodexRecord({
      type: "response_item",
      payload: {
        type: "function_call",
        input: repeatedTools,
        call_id: "x".repeat(10_000),
      },
    }, { start: 0, end: repeatedTools.length });

    expect(event.title).toBe("Nested tools · tool_0, tool_1");
    expect(event.callId).toBeNull();
    expect(event.preview.length).toBeLessThanOrEqual(220);
    expect(event.searchText.length).toBeLessThanOrEqual(505);
  });

  test("classifies completed lifecycle items from their nested records", () => {
    const cases = [
      {
        item: { type: "UserMessage", content: [{ type: "input_text", text: "Inspect the page" }] },
        expected: { kind: "user", lane: "user", label: "USER", title: "User message completed", status: null },
      },
      {
        item: { type: "AgentMessage", phase: "final_answer", content: [{ type: "output_text", text: "Done" }] },
        expected: { kind: "assistant", lane: "assistant", label: "FINAL", title: "Final response completed", status: null },
      },
      {
        item: { type: "Reasoning", summary_text: "Trace the classifier" },
        expected: { kind: "assistant", lane: "assistant", label: "THINKING", title: "Reasoning completed", status: null },
      },
      {
        item: {
          type: "CommandExecution",
          status: "failed",
          command: ["/bin/zsh", "-lc", "npm test"],
          duration: { secs: 1, nanos: 250_000_000 },
        },
        expected: {
          kind: "tool",
          lane: "tools",
          label: "ERROR",
          title: "Terminal command failed",
          status: "failed",
          explicitDurationMs: 1_250,
          preview: "/bin/zsh -lc npm test",
        },
      },
      {
        item: {
          type: "McpToolCall",
          status: "completed",
          server: "node_repl",
          tool: "js",
          arguments: { code: "1 + 1" },
          duration: { secs: 0, nanos: 425_000_000 },
        },
        expected: {
          kind: "subtool",
          lane: "tools",
          label: "MCP TOOL",
          title: "MCP completed · node_repl.js",
          status: "completed",
          explicitDurationMs: 425,
        },
      },
      {
        item: {
          type: "DynamicToolCall",
          success: false,
          namespace: "codex_app",
          tool: "create_thread",
          arguments: {},
        },
        expected: {
          kind: "subtool",
          lane: "tools",
          label: "ERROR",
          title: "Tool failed · codex_app.create_thread",
          status: "failed",
        },
      },
    ];

    for (const [index, { item, expected }] of cases.entries()) {
      const event = classifyCodexRecord({
        type: "event_msg",
        payload: { type: "item_completed", item, turn_id: "turn-1" },
      }, { start: index, end: index + 1 });

      expect(event).toMatchObject({ ...expected, turnBoundary: null, turnId: "turn-1" });
    }

    const turnComplete = classifyCodexRecord({
      type: "event_msg",
      payload: { type: "task_complete", turn_id: "turn-1", duration_ms: 900 },
    }, { start: 100, end: 101 });
    expect(turnComplete).toMatchObject({
      kind: "system",
      label: "TURN",
      title: "Turn completed",
      turnBoundary: "end",
      explicitDurationMs: 900,
    });
  });

  test("preserves developer roles and matches result hierarchy to each tool call", () => {
    const developerMessage = classifyCodexRecord({
      type: "response_item",
      payload: {
        type: "message",
        role: "developer",
        content: [{ type: "input_text", text: "Use the repository instructions" }],
      },
    }, { start: 0, end: 1 });
    expect(developerMessage).toMatchObject({
      kind: "context",
      lane: "assistant",
      label: "DEVELOPER",
      title: "Developer message",
    });

    const events = [
      classifyCodexRecord({
        type: "response_item",
        payload: { type: "custom_tool_call", input: "await tools.exec_command({})", call_id: "direct" },
      }, { start: 1, end: 2 }),
      classifyCodexRecord({
        type: "response_item",
        payload: { type: "custom_tool_call_output", output: "done", call_id: "direct" },
      }, { start: 2, end: 3 }),
      classifyCodexRecord({
        type: "response_item",
        payload: { type: "custom_tool_call", input: "await tools.mcp__node_repl__js({})", call_id: "nested" },
      }, { start: 3, end: 4 }),
      classifyCodexRecord({
        type: "response_item",
        payload: { type: "custom_tool_call_output", output: "done", call_id: "nested" },
      }, { start: 4, end: 5 }),
      classifyCodexRecord({
        type: "response_item",
        payload: { type: "custom_tool_call_output", output: "orphaned", call_id: "orphaned" },
      }, { start: 5, end: 6 }),
    ];

    expect(deriveDisplayEvents(events).map(event => event.kind)).toEqual([
      "tool",
      "tool",
      "subtool",
      "subtool",
      "tool",
    ]);
  });

  test("reads input and output from completed nested items", () => {
    const commandRecord = {
      type: "event_msg",
      payload: {
        type: "item_completed",
        item: {
          type: "CommandExecution",
          command: "npm test",
          formatted_output: "2 tests passed",
        },
      },
    };
    expect(recordInputValue(commandRecord)).toBe("npm test");
    expect(recordOutputValue(commandRecord)).toBe("2 tests passed");

    const mcpRecord = {
      type: "event_msg",
      payload: {
        type: "item_completed",
        item: {
          type: "McpToolCall",
          arguments: { code: "1 + 1" },
          result: { content: [{ type: "text", text: "2" }] },
        },
      },
    };
    expect(recordInputValue(mcpRecord)).toEqual({ code: "1 + 1" });
    expect(recordOutputValue(mcpRecord)).toEqual({
      content: [{ type: "text", text: "2" }],
    });
  });

  test("uses one-time handoffs without writing the browser capability through logging calls", () => {
    const launchers = [
      new URL("../../../packages/launcher/src/launch.mjs", import.meta.url),
      new URL("../../../packages/launcher/src/plugin-launch.mjs", import.meta.url),
    ].map(url => readFileSync(url, "utf8"));
    const launchSecurity = readFileSync(
      new URL("../../../packages/launcher/src/local-launch-security.mjs", import.meta.url),
      "utf8",
    );

    for (const launcher of launchers) {
      const loggingLines = launcher.split("\n").filter(line => /console\.(?:log|error|warn)/.test(line));
      expect(loggingLines.join("\n")).not.toContain("browserToken");
      expect(loggingLines.join("\n")).not.toContain("viewerUrl");
      expect(launcher.match(/createOneTimeBrowserHandoff/g)).toHaveLength(2);
      expect(launcher).not.toContain('|| "3000"');
      expect(launcher).not.toContain('prefix.includes("Codex Trajectory")');
    }
    expect(launchSecurity.match(/export function create[A-Za-z]+BrowserHandoff/g)).toEqual([
      "export function createOneTimeBrowserHandoff",
    ]);
  });
});

describe("token usage", () => {
  test("uses the latest incremental cache count in the total summary", () => {
    const event = classifyCodexRecord({
      type: "event_msg",
      payload: {
        type: "token_count",
        info: {
          last_token_usage: {
            input_tokens: 4_100,
            cached_input_tokens: 3_200,
            output_tokens: 520,
          },
          total_token_usage: {
            input_tokens: 16_600,
            cached_input_tokens: 12_300,
            output_tokens: 3_130,
          },
        },
      },
    }, { start: 0, end: 1 });

    expect(latestTokenUsageSummary([event])).toEqual({
      total: {
        inputTokens: 16_600,
        cachedInputTokens: 12_300,
        outputTokens: 3_130,
      },
      currentCachedInputTokens: 3_200,
    });
  });
});

describe("local launch protocol", () => {
  test("rejects aliased launch credentials before spawning either viewer", () => {
    const equalEnvironment = {
      CODEX_TRAJECTORY_BROWSER_TOKEN: BROWSER_TOKEN,
      CODEX_TRAJECTORY_READY_TOKEN: BROWSER_TOKEN,
    };
    expect(() => resolveLaunchSecrets(equalEnvironment)).toThrow(
      "CODEX_TRAJECTORY_BROWSER_TOKEN and CODEX_TRAJECTORY_READY_TOKEN must be different",
    );

    const rolloutPath = createTemporaryRollout("{}\n");
    const launcherPath = fileURLToPath(
      new URL("../../../packages/launcher/src/launch.mjs", import.meta.url),
    );
    const launch = spawnSync(process.execPath, [launcherPath, "start", rolloutPath], {
      cwd: REPOSITORY_ROOT,
      encoding: "utf8",
      env: {
        ...process.env,
        ...equalEnvironment,
        CODEX_TRAJECTORY_UI_PORT: "45123",
      },
    });
    expect(launch.status).toBe(1);
    expect(launch.stderr).toContain(
      "CODEX_TRAJECTORY_BROWSER_TOKEN and CODEX_TRAJECTORY_READY_TOKEN must be different",
    );
    expect(launch.stdout).not.toContain("Starting the viewer");

    const launchers = [
      new URL("../../../packages/launcher/src/launch.mjs", import.meta.url),
      new URL("../../../packages/launcher/src/plugin-launch.mjs", import.meta.url),
    ].map(url => readFileSync(url, "utf8"));
    for (const launcher of launchers) {
      expect(launcher.indexOf("resolveLaunchSecrets(process.env)"))
        .toBeLessThan(launcher.indexOf("const app ="));
    }
  });

  test("keeps distinct launch credentials in separate domains", async () => {
    const configured = resolveLaunchSecrets({
      CODEX_TRAJECTORY_BROWSER_TOKEN: BROWSER_TOKEN,
      CODEX_TRAJECTORY_READY_TOKEN: READY_TOKEN,
    });
    expect(configured).toEqual({
      browserToken: BROWSER_TOKEN,
      readyToken: READY_TOKEN,
    });

    const generated = resolveLaunchSecrets({});
    expect(isLaunchToken(generated.browserToken)).toBe(true);
    expect(isLaunchToken(generated.readyToken)).toBe(true);
    expect(generated.browserToken).not.toBe(generated.readyToken);

    const { endpoint } = configureRoute(createTemporaryRollout("{}\n"));
    process.env[LAUNCH_READY_TOKEN_ENV] = configured.readyToken;
    const response = await fetch(endpoint, {
      headers: { [BROWSER_CAPABILITY_HEADER]: configured.readyToken },
    });
    expect(response.status).toBe(401);
  });

  test("uses absolute trusted desktop openers and a system-only search path", () => {
    const anyExecutable = () => true;
    const darwin = resolveDesktopOpener("darwin", { PATH: "/task/bin" }, anyExecutable);
    const windows = resolveDesktopOpener("win32", {
      PATH: "C:\\task",
      SystemRoot: "D:\\Windows",
    }, anyExecutable);
    const linux = resolveDesktopOpener(
      "linux",
      { PATH: "/task/bin" },
      path => path === "/usr/bin/xdg-open",
    );

    expect(darwin.command).toBe("/usr/bin/open");
    expect(darwin.environmentOverrides.PATH).toBe("/usr/bin:/bin");
    expect(windows.command).toBe("D:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
    expect(windows.environmentOverrides.PATH).not.toContain("task");
    expect(linux.command).toBe("/usr/bin/xdg-open");
    expect(linux.environmentOverrides.PATH).toBe("/usr/bin:/bin");
    expect(() => resolveDesktopOpener("win32", {
      SystemRoot: "C:\\Users\\attacker\\Windows",
    }, anyExecutable)).toThrow("drive-root Windows directory");
  });

  test("anchors the Next executable to the viewer and resolves caller-relative rollout paths", () => {
    const callerDirectory = mkdtempSync(join(tmpdir(), "codex-launch-caller-test-"));
    temporaryDirectories.push(callerDirectory);
    const relativeDirectory = join(callerDirectory, "relative");
    const rolloutPath = join(relativeDirectory, "rollout.jsonl");
    mkdirSync(relativeDirectory);
    writeFileSync(rolloutPath, "{}\n");
    const config = resolveRolloutConfig({
      args: ["relative/rollout.jsonl"],
      env: {},
      cwd: callerDirectory,
    });

    expect(NEXT_CLI_ENTRYPOINT.startsWith(REPOSITORY_ROOT)).toBe(true);
    expect(NEXT_CLI_ENTRYPOINT.startsWith(callerDirectory)).toBe(false);
    expect(NEXT_CLI_ENTRYPOINT.replaceAll("\\", "/"))
      .toContain("/node_modules/next/dist/bin/next");
    expect(config.rolloutPath).toBe(realpathSync(rolloutPath));

    const launcher = readFileSync(
      new URL("../../../packages/launcher/src/launch.mjs", import.meta.url),
      "utf8",
    );
    const packageManifest = JSON.parse(
      readFileSync(new URL("../../../package.json", import.meta.url), "utf8"),
    ) as { scripts: Record<string, string> };
    const pluginManifest = JSON.parse(
      readFileSync(
        new URL("../../../plugins/trajectory/.codex-plugin/plugin.json", import.meta.url),
        "utf8",
      ),
    ) as { name: string; interface: { displayName: string } };
    expect(launcher).toContain("NEXT_CLI_ENTRYPOINT");
    expect(launcher).toContain("resolveDesktopOpener");
    expect(launcher).toContain("cwd: VIEWER_ROOT");
    expect(launcher.match(/spawn\(process\.execPath/g)).toHaveLength(1);
    expect(launcher).not.toContain("SOURCE_SERVER_ENTRYPOINT");
    expect(launcher).not.toContain("run-next.mjs");
    expect(packageManifest.scripts).toMatchObject({
      build: "node packages/launcher/src/launch.mjs build",
      demo: "node packages/launcher/src/launch.mjs dev fixtures/sample-rollout.jsonl",
      dev: "node packages/launcher/src/launch.mjs dev",
      "plugin:install": "node scripts/install-plugin.mjs",
      "plugin:package": "node scripts/package-plugin.mjs",
      start: "node packages/launcher/src/launch.mjs start",
    });
    expect(packageManifest.scripts).not.toHaveProperty("source");
    expect(packageManifest.scripts).not.toHaveProperty("dev:app");
    expect(packageManifest.scripts).not.toHaveProperty("start:app");
    expect(pluginManifest.name).toBe("trajectory");
    expect(pluginManifest.interface.displayName).toBe("Codex Trajectory");
    expect(existsSync(
      new URL("../../../packages/launcher/src/run-next.mjs", import.meta.url),
    )).toBe(false);
    expect(launcher).not.toContain('command = "osascript"');
    expect(launcher).not.toContain('command = "powershell.exe"');
    expect(launcher).not.toContain('command = "xdg-open"');
    expect(launcher).not.toContain("spawn(npmCommand");
  });

  test("resolves the current Codex task only within its configured sessions directory", () => {
    const codexHome = mkdtempSync(join(tmpdir(), "codex-launch-session-test-"));
    temporaryDirectories.push(codexHome);
    const sessionId = "01234567-89ab-cdef-0123-456789abcdef";
    const threadId = "fedcba98-7654-3210-fedc-ba9876543210";
    const sessionDirectory = join(codexHome, "sessions/2026/08/23");
    mkdirSync(sessionDirectory, { recursive: true });
    const sessionRollout = join(sessionDirectory, `rollout-session-${sessionId}.jsonl`);
    const threadRollout = join(sessionDirectory, `rollout-thread-${threadId}.jsonl`);
    writeFileSync(sessionRollout, "{}\n");
    writeFileSync(threadRollout, "{}\n");

    const currentTask = resolveRolloutConfig({
      args: [],
      env: {
        CODEX_HOME: codexHome,
        CODEX_SESSION_ID: sessionId,
        CODEX_THREAD_ID: threadId,
      },
      cwd: REPOSITORY_ROOT,
    });
    expect(currentTask.rolloutPath).toBe(realpathSync(sessionRollout));

    const configuredRollout = createTemporaryRollout("{}\n");
    const configured = resolveRolloutConfig({
      args: [],
      env: {
        CODEX_HOME: codexHome,
        CODEX_ROLLOUT_PATH: configuredRollout,
        CODEX_SESSION_ID: sessionId,
      },
      cwd: REPOSITORY_ROOT,
    });
    expect(configured.rolloutPath).toBe(realpathSync(configuredRollout));

    const explicitRollout = createTemporaryRollout("{}\n");
    const explicit = resolveRolloutConfig({
      args: [explicitRollout],
      env: {
        CODEX_ROLLOUT_PATH: configuredRollout,
        CODEX_SESSION_ID: sessionId,
      },
      cwd: REPOSITORY_ROOT,
    });
    expect(explicit.rolloutPath).toBe(realpathSync(explicitRollout));

    const duplicateDirectory = join(codexHome, "sessions/2026/08/24");
    mkdirSync(duplicateDirectory, { recursive: true });
    writeFileSync(join(duplicateDirectory, `rollout-duplicate-${sessionId}.jsonl`), "{}\n");
    expect(() => resolveRolloutConfig({
      args: [],
      env: { CODEX_HOME: codexHome, CODEX_SESSION_ID: sessionId },
      cwd: REPOSITORY_ROOT,
    })).toThrow("Multiple rollout files match");
    expect(() => resolveRolloutConfig({
      args: [],
      env: { CODEX_HOME: codexHome, CODEX_SESSION_ID: "../outside" },
      cwd: REPOSITORY_ROOT,
    })).toThrow("task identifier is invalid");
  });

  test("allocates distinct available UI ports concurrently unless an integrator configures one", async () => {
    const randomPorts = await Promise.all(
      Array.from({ length: 16 }, () => selectUiPort(undefined)),
    );
    expect(new Set(randomPorts).size).toBe(randomPorts.length);
    for (const randomPort of randomPorts) {
      expect(Number.isInteger(randomPort)).toBe(true);
      expect(randomPort).toBeGreaterThan(0);
      expect(randomPort).toBeLessThanOrEqual(65_535);
    }
    await expect(selectUiPort("45123")).resolves.toBe(45_123);
    await expect(selectUiPort("70000")).rejects.toThrow("integer from 1 to 65535");
  });

  test("creates a fresh high-entropy localhost hostname for every launch", () => {
    const first = createUiHostname();
    const second = createUiHostname();

    expect(isUiHostname(first)).toBe(true);
    expect(isUiHostname(second)).toBe(true);
    expect(first).not.toBe(second);
    expect(isUiHostname("127.0.0.1")).toBe(false);
    expect(isUiHostname("codex-attacker.localhost")).toBe(false);

    const launcher = readFileSync(
      new URL("../../../packages/launcher/src/launch.mjs", import.meta.url),
      "utf8",
    );
    expect(launcher).toContain("createUiHostname()");
    expect(launcher).toContain("[UI_HOST_ENV]: uiHostname");
    expect(launcher).toContain("http://${uiHostname}:${uiPort}");
  });

  test("authenticates readiness with a launch-specific response value", () => {
    delete process.env[LAUNCH_READY_TOKEN_ENV];
    const unavailable = readinessGet();
    expect(unavailable.status).toBe(503);
    expect(unavailable.headers.get(LAUNCH_READY_HEADER)).toBeNull();

    process.env[LAUNCH_READY_TOKEN_ENV] = READY_TOKEN;
    delete process.env.CODEX_ROLLOUT_PATH;
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(readinessGet().status).toBe(503);
    errorLog.mockRestore();

    process.env.CODEX_ROLLOUT_PATH = createTemporaryRollout("{}\n");
    const ready = readinessGet();
    expect(ready.status).toBe(204);
    expect(ready.headers.get(LAUNCH_READY_HEADER)).toBe(READY_TOKEN);
    expect(ready.headers.get("cache-control")).toBe("no-store");
  });

  test("keeps the final capability out of browser-opener arguments and environment", async () => {
    const viewerUrl = `http://${UI_HOST}:45123/#token=${BROWSER_TOKEN}`;
    const handoff = await createOneTimeBrowserHandoff(viewerUrl);
    const launcher = readFileSync(
      new URL("../../../packages/launcher/src/launch.mjs", import.meta.url),
      "utf8",
    );
    const openViewer = launcher.slice(
      launcher.indexOf("async function openViewer()"),
      launcher.indexOf("async function openViewerWhenReady()"),
    );

    try {
      expect(handoff.browserUrl).not.toContain(BROWSER_TOKEN);
      expect(openViewer.indexOf("resolveDesktopOpener")).toBeLessThan(
        openViewer.indexOf("await createOneTimeBrowserHandoff"),
      );
      expect(openViewer).toContain(": [handoff.browserUrl]");
      expect(openViewer).toContain("opener.stdin.end(handoff.browserUrl)");
      expect(openViewer).not.toContain("[viewerUrl]");
      expect(openViewer).not.toContain("stdin.end(viewerUrl)");
      expect(openViewer).not.toContain("setTimeout");

      expect(sanitizedOpenerEnvironment({
        CODEX_ROLLOUT_PATH: "/private/rollout.jsonl",
        CODEX_TRAJECTORY_BROWSER_TOKEN: BROWSER_TOKEN,
        CODEX_TRAJECTORY_READY_TOKEN: READY_TOKEN,
        UNRELATED_API_KEY: "do-not-forward",
        PATH: "/usr/bin",
      })).toEqual({ PATH: "/usr/bin" });
      expect(sanitizedOpenerEnvironment(
        { Path: "/task/bin", SystemRoot: "C:\\task" },
        { PATH: "/usr/bin:/bin" },
      )).toEqual({ PATH: "/usr/bin:/bin", SystemRoot: "C:\\task" });
    } finally {
      handoff.cleanup();
      handoff.cleanup();
    }
  });

  test("exchanges the browser capability through a single-use loopback redirect", async () => {
    const viewerUrl = `http://${UI_HOST}:45123/#token=${BROWSER_TOKEN}`;
    expect(() => createOneTimeBrowserHandoff(
      `http://127.0.0.1:45123/#token=${BROWSER_TOKEN}`,
    )).toThrow("browser handoff URL is invalid");
    const handoff = await createOneTimeBrowserHandoff(viewerUrl);

    try {
      expect(handoff.browserUrl).toMatch(/^http:\/\/127[.]0[.]0[.]1:\d+\/open\//);
      expect(handoff.browserUrl).not.toContain(BROWSER_TOKEN);
      const response = await fetch(handoff.browserUrl, { redirect: "manual" });
      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe(viewerUrl);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("referrer-policy")).toBe("no-referrer");
      const secondStatus = await fetch(handoff.browserUrl, { redirect: "manual" })
        .then(secondResponse => secondResponse.status, () => null);
      expect(secondStatus).not.toBe(302);
    } finally {
      handoff.cleanup();
      handoff.cleanup();
    }
  });
});

describe("browser data route", () => {
  test("requires an explicit browser capability and serves only authenticated local requests", async () => {
    const contents = `${userRecord(0)}\n`;
    configureRoute(createTemporaryRollout(contents));
    const url = `http://${UI_HOST}:${UI_PORT}/api/thread-data`;

    const missingCapability = threadDataGet(new NextRequest(url, {
      headers: { Host: `${UI_HOST}:${UI_PORT}`, Range: "bytes=0-0" },
    }));
    expect(missingCapability.status).toBe(401);

    const ambientCookie = threadDataGet(new NextRequest(url, {
      headers: {
        Cookie: `codex_trajectory_session=${BROWSER_TOKEN}`,
        Host: `${UI_HOST}:${UI_PORT}`,
        Range: "bytes=0-0",
      },
    }));
    expect(ambientCookie.status).toBe(401);

    const hostileOrigin = threadDataGet(new NextRequest(url, {
      headers: {
        [BROWSER_CAPABILITY_HEADER]: BROWSER_TOKEN,
        Host: `${UI_HOST}:${UI_PORT}`,
        Origin: "http://attacker.example",
        Range: "bytes=0-0",
      },
    }));
    expect(hostileOrigin.status).toBe(403);

    const hostileHost = threadDataGet(new NextRequest(url, {
      headers: {
        [BROWSER_CAPABILITY_HEADER]: BROWSER_TOKEN,
        Host: "rebound.attacker.example",
        Range: "bytes=0-0",
      },
    }));
    expect(hostileHost.status).toBe(403);

    const hostileUrl = threadDataGet(new NextRequest(
      `http://attacker.example:${UI_PORT}/api/thread-data`,
      {
        headers: {
          [BROWSER_CAPABILITY_HEADER]: BROWSER_TOKEN,
          Host: `${UI_HOST}:${UI_PORT}`,
          Range: "bytes=0-0",
        },
      },
    ));
    expect(hostileUrl.status).toBe(403);

    const staleHost = "codex-fedcba9876543210fedcba9876543210.localhost";
    const staleOrigin = threadDataGet(new NextRequest(
      `http://${staleHost}:${UI_PORT}/api/thread-data`,
      {
        headers: {
          [BROWSER_CAPABILITY_HEADER]: BROWSER_TOKEN,
          Host: `${staleHost}:${UI_PORT}`,
          Origin: `http://${staleHost}:${UI_PORT}`,
          Range: "bytes=0-0",
        },
      },
    ));
    expect(staleOrigin.status).toBe(403);

    const response = threadDataGet(new NextRequest(url, {
      headers: {
        [BROWSER_CAPABILITY_HEADER]: BROWSER_TOKEN,
        Host: `${UI_HOST}:${UI_PORT}`,
        Origin: `http://${UI_HOST}:${UI_PORT}`,
        Range: `bytes=0-${Buffer.byteLength(contents) - 1}`,
      },
    }));
    expect(response.status).toBe(206);
    expect(response.headers.get("x-source-name")).toBe("rollout.jsonl");
    expect(response.headers.get("x-codex-trajectory-token")).toBeNull();
    expect(await response.text()).toBe(contents);
  });
});
