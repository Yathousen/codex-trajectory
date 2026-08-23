import { randomBytes, randomInt } from "node:crypto";
import { createServer } from "node:net";

export const LAUNCH_READY_PATH = "/api/ready";
export const LAUNCH_READY_HEADER = "x-codex-trajectory-ready";
export const LAUNCH_READY_TOKEN_ENV = "CODEX_TRAJECTORY_READY_TOKEN";
export const UI_HOST_ENV = "CODEX_TRAJECTORY_UI_HOST";

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,256}$/;
const UI_HOST_PATTERN = /^codex-[a-f0-9]{32}\.localhost$/;

export function isLaunchToken(value) {
  return TOKEN_PATTERN.test(value || "");
}

export function createUiHostname() {
  return `codex-${randomBytes(16).toString("hex")}.localhost`;
}

export function isUiHostname(value) {
  return UI_HOST_PATTERN.test(value || "");
}

function configuredUiPort(value) {
  if (value === undefined || value === "") return null;
  if (!/^\d+$/.test(value)) {
    throw new Error("CODEX_TRAJECTORY_UI_PORT must be an integer from 1 to 65535.");
  }
  const port = Number(value);
  if (port < 1 || port > 65_535) {
    throw new Error("CODEX_TRAJECTORY_UI_PORT must be an integer from 1 to 65535.");
  }
  return port;
}

function probeUiPort(port) {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.close(error => error ? reject(error) : resolve(port));
    });
  });
}

async function findAvailableUiPort() {
  for (let attempt = 0; attempt < 64; attempt += 1) {
    const candidate = randomInt(1_024, 65_536);
    try {
      return await probeUiPort(candidate);
    } catch (error) {
      if (!(error instanceof Error) || !Reflect.has(error, "code") || error.code !== "EADDRINUSE") throw error;
    }
  }
  throw new Error("Unable to allocate a random local UI port.");
}

export async function selectUiPort(configuredValue) {
  return configuredUiPort(configuredValue) ?? await findAvailableUiPort();
}
