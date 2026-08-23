import {
  appendFileSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { NextRequest } from "next/server";
import { afterEach, describe, expect, test } from "vitest";
import { GET as threadDataGet, HEAD as threadDataHead } from "../src/app/api/thread-data/route";
import { BROWSER_CAPABILITY_HEADER } from "@codex-trajectory/shared/browser-capability";
import {
  MAX_ACTIVE_STREAMS,
  MAX_RANGE_BYTES,
  resetRolloutSourceForTests,
} from "../src/server/rollout-source";
import {
  UI_HOST_ENV,
  resolveRolloutConfig,
  terminalText,
} from "../../../packages/launcher/src/local-launch-security.mjs";

const BROWSER_TOKEN = "browser-test-token-0123456789abcdef";
const UI_HOST = "codex-0123456789abcdef0123456789abcdef.localhost";
const UI_PORT = 3210;
const ROUTE_URL = `http://${UI_HOST}:${UI_PORT}/api/thread-data`;
const originalEnvironment = {
  browserToken: process.env.CODEX_TRAJECTORY_BROWSER_TOKEN,
  rolloutPath: process.env.CODEX_ROLLOUT_PATH,
  uiHost: process.env[UI_HOST_ENV],
  uiPort: process.env.CODEX_TRAJECTORY_UI_PORT,
};
const temporaryDirectories: string[] = [];

afterEach(() => {
  resetRolloutSourceForTests();
  restoreEnvironment("CODEX_TRAJECTORY_BROWSER_TOKEN", originalEnvironment.browserToken);
  restoreEnvironment("CODEX_ROLLOUT_PATH", originalEnvironment.rolloutPath);
  restoreEnvironment(UI_HOST_ENV, originalEnvironment.uiHost);
  restoreEnvironment("CODEX_TRAJECTORY_UI_PORT", originalEnvironment.uiPort);
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function restoreEnvironment(name: string, value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

function createTemporaryRollout(contents = "{\"type\":\"sample\"}\n") {
  const directory = mkdtempSync(join(tmpdir(), "codex-trajectory-route-test-"));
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
}

function authorizedRequest(method: "GET" | "HEAD", headers?: HeadersInit): NextRequest {
  const requestHeaders = new Headers({
    [BROWSER_CAPABILITY_HEADER]: BROWSER_TOKEN,
    Host: `${UI_HOST}:${UI_PORT}`,
    Origin: `http://${UI_HOST}:${UI_PORT}`,
  });
  for (const [name, value] of new Headers(headers)) requestHeaders.set(name, value);
  return new NextRequest(ROUTE_URL, { headers: requestHeaders, method });
}

describe("rollout configuration", () => {
  test("accepts one CLI path or environment fallback and resolves it from the caller directory", () => {
    const rolloutPath = createTemporaryRollout();
    const cliConfig = resolveRolloutConfig({
      args: [rolloutPath],
      env: { CODEX_ROLLOUT_PATH: "/ignored.jsonl" },
      cwd: process.cwd(),
    });
    const environmentConfig = resolveRolloutConfig({
      args: [],
      env: { CODEX_ROLLOUT_PATH: rolloutPath },
      cwd: process.cwd(),
    });

    expect(cliConfig.rolloutPath).toBe(realpathSync(rolloutPath));
    expect(environmentConfig.rolloutPath).toBe(realpathSync(rolloutPath));
  });

  test("rejects missing paths, extra arguments, and non-files", () => {
    const directory = mkdtempSync(join(tmpdir(), "codex-trajectory-config-test-"));
    temporaryDirectories.push(directory);

    expect(() => resolveRolloutConfig({ args: [], env: {}, cwd: process.cwd() }))
      .toThrow("No rollout file");
    expect(() => resolveRolloutConfig({
      args: [createTemporaryRollout(), createTemporaryRollout()],
      env: {},
      cwd: process.cwd(),
    })).toThrow("Pass one rollout JSONL path");
    expect(() => resolveRolloutConfig({ args: [directory], env: {}, cwd: process.cwd() }))
      .toThrow("is not a file");
  });

  test("escapes terminal controls and bidirectional formatting characters", () => {
    expect(terminalText("rollout\u001b[31m\n\u202e.jsonl"))
      .toBe('"rollout\\u001b[31m\\n\\u202e.jsonl"');
  });
});

describe("Next thread-data route", () => {
  test("serves authenticated metadata and bounded ranges without exposing the absolute path", async () => {
    const contents = "{\"type\":\"sample\",\"value\":1}\n";
    const rolloutPath = createTemporaryRollout(contents);
    configureRoute(rolloutPath);

    const metadata = threadDataHead(authorizedRequest("HEAD"));
    expect(metadata.status).toBe(200);
    expect(metadata.headers.get("content-length")).toBe(String(Buffer.byteLength(contents)));
    expect(metadata.headers.get("x-source-name")).toBe("rollout.jsonl");
    expect(metadata.headers.get("x-source-path")).toBeNull();
    expect(metadata.headers.get("access-control-allow-origin")).toBeNull();
    expect([...metadata.headers.values()].join("\n")).not.toContain(rolloutPath);

    const range = threadDataGet(authorizedRequest("GET", { Range: "bytes=0-15" }));
    expect(range.status).toBe(206);
    expect(range.headers.get("content-range")).toBe(`bytes 0-15/${Buffer.byteLength(contents)}`);
    expect(await range.text()).toBe(contents.slice(0, 16));
  });

  test("rejects missing capabilities before opening or describing the rollout", async () => {
    const rolloutPath = createTemporaryRollout();
    configureRoute(rolloutPath);
    const missing = threadDataGet(new NextRequest(ROUTE_URL, {
      headers: {
        Host: `${UI_HOST}:${UI_PORT}`,
        Range: "bytes=0-1",
      },
    }));

    expect(missing.status).toBe(401);
    expect(missing.headers.get("x-source-name")).toBeNull();
    expect(missing.headers.get("content-range")).toBeNull();
    expect(await missing.text()).not.toContain(rolloutPath);
  });

  test("rejects unbounded, malformed, oversized, cross-site, and hostile-host reads", async () => {
    const contents = "x".repeat(MAX_RANGE_BYTES + 2);
    configureRoute(createTemporaryRollout(contents));

    expect(threadDataGet(authorizedRequest("GET")).status).toBe(400);
    expect(threadDataGet(authorizedRequest("GET", { Range: "bytes=2-1" })).status).toBe(416);

    const oversized = threadDataGet(authorizedRequest("GET", {
      Range: `bytes=0-${MAX_RANGE_BYTES}`,
    }));
    expect(oversized.status).toBe(416);
    expect(oversized.headers.get("content-range")).toBe(`bytes */${Buffer.byteLength(contents)}`);

    const crossSite = threadDataGet(authorizedRequest("GET", {
      Range: "bytes=0-1",
      "Sec-Fetch-Site": "cross-site",
    }));
    expect(crossSite.status).toBe(403);

    const hostileHost = threadDataGet(authorizedRequest("GET", {
      Host: "attacker.example",
      Range: "bytes=0-1",
    }));
    expect(hostileHost.status).toBe(403);
  });

  test.skipIf(process.platform === "win32")("keeps serving the pinned file after a path swap", async () => {
    const originalContents = "{\"type\":\"original\"}\n";
    const rolloutPath = createTemporaryRollout(originalContents);
    configureRoute(rolloutPath);
    expect(threadDataHead(authorizedRequest("HEAD")).status).toBe(200);

    const movedPath = join(dirname(rolloutPath), "original.jsonl");
    const replacementPath = join(dirname(rolloutPath), "replacement.jsonl");
    renameSync(rolloutPath, movedPath);
    writeFileSync(replacementPath, "{\"type\":\"replacement-secret\"}\n");
    symlinkSync(replacementPath, rolloutPath);

    const response = threadDataGet(authorizedRequest("GET", {
      Range: `bytes=0-${Buffer.byteLength(originalContents) - 1}`,
    }));
    expect(response.status).toBe(206);
    expect(await response.text()).toBe(originalContents);
  });

  test("reports appended bytes through metadata and range reads", async () => {
    const originalContents = "{\"type\":\"original\"}\n";
    const appendedContents = "{\"type\":\"appended\"}\n";
    const rolloutPath = createTemporaryRollout(originalContents);
    configureRoute(rolloutPath);
    expect(threadDataHead(authorizedRequest("HEAD")).headers.get("content-length"))
      .toBe(String(Buffer.byteLength(originalContents)));

    appendFileSync(rolloutPath, appendedContents);
    const totalSize = Buffer.byteLength(originalContents + appendedContents);
    expect(threadDataHead(authorizedRequest("HEAD")).headers.get("content-length"))
      .toBe(String(totalSize));

    const response = threadDataGet(authorizedRequest("GET", {
      Range: `bytes=${Buffer.byteLength(originalContents)}-${totalSize - 1}`,
    }));
    expect(await response.text()).toBe(appendedContents);
  });

  test("limits simultaneous range streams and releases capacity when streams are cancelled", async () => {
    configureRoute(createTemporaryRollout("x".repeat(MAX_RANGE_BYTES)));
    const responses: Response[] = [];

    try {
      for (let index = 0; index < MAX_ACTIVE_STREAMS; index += 1) {
        const response = threadDataGet(authorizedRequest("GET", { Range: "bytes=0-65535" }));
        expect(response.status).toBe(206);
        responses.push(response);
      }

      const busy = threadDataGet(authorizedRequest("GET", { Range: "bytes=0-0" }));
      expect(busy.status).toBe(503);
      expect(busy.headers.get("retry-after")).toBe("1");
      await busy.arrayBuffer();
    } finally {
      await Promise.all(responses.map(response => response.body?.cancel()));
    }

    const available = threadDataGet(authorizedRequest("GET", { Range: "bytes=0-0" }));
    expect(available.status).toBe(206);
    expect(await available.text()).toBe("x");
  });
});
