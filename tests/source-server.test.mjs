import {
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { resolveSourceConfig } from "../server/source-config.mjs";
import { createCodexSourceServer } from "../server/source-server.mjs";
import { terminalText } from "../server/terminal-text.mjs";

const SOURCE_TOKEN = "source-test-token-0123456789abcdef";
const servers = [];
const temporaryDirectories = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise(resolve => server.close(resolve))));
  for (const directory of temporaryDirectories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function createTemporaryRollout(contents = "{\"type\":\"sample\"}\n") {
  const directory = mkdtempSync(join(tmpdir(), "codex-trajectory-test-"));
  const rolloutPath = join(directory, "rollout.jsonl");
  writeFileSync(rolloutPath, contents);
  temporaryDirectories.push(directory);
  return rolloutPath;
}

async function startServer(rolloutPath, options = {}) {
  const server = createCodexSourceServer({
    rolloutPath,
    sourceToken: SOURCE_TOKEN,
    ...options,
  });
  servers.push(server);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("The test source server did not expose a TCP address.");
  return { endpoint: `http://127.0.0.1:${address.port}/thread-data`, server };
}

function authorizedFetch(endpoint, init = {}) {
  const headers = new Headers(init.headers);
  headers.set("X-Codex-Trajectory-Token", SOURCE_TOKEN);
  return fetch(endpoint, { ...init, headers });
}

function openPausedRange(endpoint, end) {
  return new Promise((resolve, reject) => {
    const url = new URL(endpoint);
    const request = httpRequest(url, {
      headers: {
        Range: `bytes=0-${end}`,
        "X-Codex-Trajectory-Token": SOURCE_TOKEN,
      },
    });
    request.once("error", reject);
    request.once("response", response => {
      response.pause();
      resolve({ request, response });
    });
    request.end();
  });
}

function requestStatus(endpoint, headers) {
  return new Promise((resolve, reject) => {
    const request = httpRequest(new URL(endpoint), { headers });
    request.once("error", reject);
    request.once("response", response => {
      const status = response.statusCode;
      response.resume();
      response.once("end", () => resolve(status));
    });
    request.end();
  });
}

async function waitForReleasedStream(endpoint) {
  let status = 503;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const response = await authorizedFetch(endpoint, { headers: { Range: "bytes=0-0" } });
    status = response.status;
    await response.arrayBuffer();
    if (status === 206) return status;
    await new Promise(resolve => setImmediate(resolve));
  }
  return status;
}

describe("source configuration", () => {
  test("accepts one CLI path and validates the source port and capability", () => {
    const rolloutPath = createTemporaryRollout();
    const config = resolveSourceConfig({
      args: [rolloutPath],
      env: {
        CODEX_TRAJECTORY_SOURCE_PORT: "9123",
        CODEX_TRAJECTORY_SOURCE_TOKEN: SOURCE_TOKEN,
      },
      cwd: process.cwd(),
    });

    expect(config.rolloutPath).toBe(realpathSync(rolloutPath));
    expect(config.host).toBe("127.0.0.1");
    expect(config.port).toBe(9123);
    expect(config.sourceToken).toBe(SOURCE_TOKEN);
  });

  test("rejects missing paths, invalid ports, and weak capabilities", () => {
    expect(() => resolveSourceConfig({ args: [], env: {}, cwd: process.cwd() })).toThrow("No rollout file");
    expect(() => resolveSourceConfig({
      args: [createTemporaryRollout()],
      env: {
        CODEX_TRAJECTORY_SOURCE_PORT: "70000",
        CODEX_TRAJECTORY_SOURCE_TOKEN: SOURCE_TOKEN,
      },
      cwd: process.cwd(),
    })).toThrow("must be an integer");
    expect(() => resolveSourceConfig({
      args: [createTemporaryRollout()],
      env: { CODEX_TRAJECTORY_SOURCE_TOKEN: "too-short" },
      cwd: process.cwd(),
    })).toThrow("SOURCE_TOKEN");
  });

  test("escapes terminal controls and bidirectional formatting characters", () => {
    expect(terminalText("rollout\u001b[31m\n\u202e.jsonl"))
      .toBe('"rollout\\u001b[31m\\n\\u202e.jsonl"');
  });
});

describe("local source server", () => {
  test("serves authenticated bounded ranges without exposing the absolute path or CORS", async () => {
    const contents = "{\"type\":\"sample\",\"value\":1}\n";
    const { endpoint } = await startServer(createTemporaryRollout(contents), { maxRangeBytes: 16 });

    const metadata = await authorizedFetch(endpoint, { method: "HEAD" });
    expect(metadata.status).toBe(200);
    expect(metadata.headers.get("x-source-name")).toBe("rollout.jsonl");
    expect(metadata.headers.get("x-source-path")).toBeNull();
    expect(metadata.headers.get("access-control-allow-origin")).toBeNull();

    const range = await authorizedFetch(endpoint, { headers: { Range: "bytes=0-15" } });
    expect(range.status).toBe(206);
    expect(await range.text()).toBe(contents.slice(0, 16));

    const oversized = await authorizedFetch(endpoint, { headers: { Range: "bytes=0-16" } });
    expect(oversized.status).toBe(416);
  });

  test("rejects missing or incorrect source capabilities before returning metadata", async () => {
    const { endpoint } = await startServer(createTemporaryRollout());

    const missing = await fetch(endpoint, { method: "HEAD" });
    expect(missing.status).toBe(401);
    expect(missing.headers.get("x-source-name")).toBeNull();
    expect(missing.headers.get("content-range")).toBeNull();
    expect(missing.headers.get("content-length")).toBeNull();

    const missingRange = await fetch(endpoint, { headers: { Range: "bytes=0-1" } });
    expect(missingRange.status).toBe(401);
    expect(missingRange.headers.get("x-source-name")).toBeNull();
    expect(missingRange.headers.get("content-range")).toBeNull();
    expect(missingRange.headers.get("content-length")).toBeNull();
    expect(await missingRange.text()).toBe("");

    const incorrect = await fetch(endpoint, {
      method: "HEAD",
      headers: { "X-Codex-Trajectory-Token": `${SOURCE_TOKEN}x` },
    });
    expect(incorrect.status).toBe(401);
    expect(incorrect.headers.get("x-source-name")).toBeNull();
    expect(incorrect.headers.get("content-length")).toBeNull();
  });

  test("rejects unbounded, cross-site, and hostile-host reads", async () => {
    const { endpoint } = await startServer(createTemporaryRollout());

    const unbounded = await authorizedFetch(endpoint);
    expect(unbounded.status).toBe(400);

    const crossSite = await authorizedFetch(endpoint, {
      headers: { Range: "bytes=0-1", "Sec-Fetch-Site": "cross-site" },
    });
    expect(crossSite.status).toBe(403);

    const hostileHost = await requestStatus(endpoint, {
      Host: "attacker.example",
      Range: "bytes=0-1",
      "X-Codex-Trajectory-Token": SOURCE_TOKEN,
    });
    expect(hostileHost).toBe(403);

    const userInfoHost = await requestStatus(endpoint, {
      Host: "attacker@127.0.0.1",
      Range: "bytes=0-1",
      "X-Codex-Trajectory-Token": SOURCE_TOKEN,
    });
    expect(userInfoHost).toBe(403);
  });

  test.skipIf(process.platform === "win32")("keeps serving the originally opened file after a path swap", async () => {
    const originalContents = "{\"type\":\"original\"}\n";
    const rolloutPath = createTemporaryRollout(originalContents);
    const { endpoint } = await startServer(rolloutPath);
    const movedPath = join(dirname(rolloutPath), "original.jsonl");
    const replacementPath = join(dirname(rolloutPath), "replacement.jsonl");

    renameSync(rolloutPath, movedPath);
    writeFileSync(replacementPath, "{\"type\":\"replacement-secret\"}\n");
    symlinkSync(replacementPath, rolloutPath);

    const response = await authorizedFetch(endpoint, {
      headers: { Range: `bytes=0-${Buffer.byteLength(originalContents) - 1}` },
    });
    expect(response.status).toBe(206);
    expect(await response.text()).toBe(originalContents);
  });

  test("limits simultaneous range streams and keeps bounded server timeouts", async () => {
    const contents = "x".repeat(8 * 1024 * 1024);
    const { endpoint, server } = await startServer(createTemporaryRollout(contents), {
      maxActiveStreams: 1,
      maxConnections: 4,
      maxRangeBytes: Buffer.byteLength(contents),
    });
    const first = await openPausedRange(endpoint, Buffer.byteLength(contents) - 1);

    try {
      expect(first.response.statusCode).toBe(206);
      const second = await authorizedFetch(endpoint, { headers: { Range: "bytes=0-0" } });
      expect(second.status).toBe(503);
      expect(second.headers.get("retry-after")).toBe("1");
      await second.arrayBuffer();
      expect(server.maxConnections).toBe(4);
      expect(server.requestTimeout).toBe(15_000);
      expect(server.headersTimeout).toBe(10_000);
      expect(server.keepAliveTimeout).toBe(2_000);
      expect(server.maxRequestsPerSocket).toBe(100);
      first.response.destroy();
      first.request.destroy();
      expect(await waitForReleasedStream(endpoint)).toBe(206);
    } finally {
      first.response.destroy();
      first.request.destroy();
    }
  });
});
