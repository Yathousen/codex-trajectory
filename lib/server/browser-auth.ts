import { timingSafeEqual } from "node:crypto";
import { BROWSER_CAPABILITY_HEADER } from "../browser-capability";
import { isUiHostname, UI_HOST_ENV } from "../../server/launch-protocol.mjs";

export { BROWSER_CAPABILITY_HEADER };
export const SOURCE_TOKEN_HEADER = "x-codex-trajectory-token";

const SOURCE_HOST = "127.0.0.1";
const DEFAULT_UI_PORT = 3000;
const DEFAULT_SOURCE_PORT = 8789;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,256}$/;

function configuredPort(name: string, fallback: number): number | null {
  const raw = process.env[name] ?? String(fallback);
  if (!/^\d+$/.test(raw)) return null;
  const port = Number(raw);
  return port >= 1 && port <= 65_535 ? port : null;
}

function configuredToken(name: string): string | null {
  const value = process.env[name];
  return TOKEN_PATTERN.test(value ?? "") ? value ?? null : null;
}

function safeTokenMatch(candidate: string | null | undefined, expected: string | null): boolean {
  if (!candidate || !expected) return false;
  const candidateBytes = Buffer.from(candidate);
  const expectedBytes = Buffer.from(expected);
  return candidateBytes.length === expectedBytes.length && timingSafeEqual(candidateBytes, expectedBytes);
}

export function browserToken(): string | null {
  return configuredToken("CODEX_TRAJECTORY_BROWSER_TOKEN");
}

export function sourceToken(): string | null {
  return configuredToken("CODEX_TRAJECTORY_SOURCE_TOKEN");
}

export function sourceEndpoint(): string | null {
  const port = configuredPort("CODEX_TRAJECTORY_SOURCE_PORT", DEFAULT_SOURCE_PORT);
  return port === null ? null : `http://${SOURCE_HOST}:${port}/thread-data`;
}

export function isValidBrowserCapability(value: string | null | undefined): boolean {
  return safeTokenMatch(value, browserToken());
}

export function isExpectedBrowserRequest(request: Request): boolean {
  const uiPort = configuredPort("CODEX_TRAJECTORY_UI_PORT", DEFAULT_UI_PORT);
  const uiHostname = process.env[UI_HOST_ENV];
  if (uiPort === null || !isUiHostname(uiHostname)) return false;

  const expectedOrigin = new URL(`http://${uiHostname}:${uiPort}`).origin;
  const expectedHost = uiPort === 80 ? uiHostname : `${uiHostname}:${uiPort}`;
  const url = new URL(request.url);
  const normalizedLocalUrl = url.protocol === "http:"
    && (url.hostname === uiHostname || url.hostname === SOURCE_HOST || url.hostname === "localhost")
    && (url.port === String(uiPort) || (uiPort === 80 && url.port === ""));
  if (!normalizedLocalUrl || request.headers.get("host") !== expectedHost) return false;

  const origin = request.headers.get("origin");
  if (origin !== null && origin !== expectedOrigin) return false;

  return request.headers.get("sec-fetch-site") !== "cross-site";
}
