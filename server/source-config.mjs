import { realpathSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { terminalText } from "./terminal-text.mjs";

export const SOURCE_HOST = "127.0.0.1";
export const DEFAULT_SOURCE_PORT = 8789;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,256}$/;

function readPort(value, fallback) {
  if (value === undefined || value === "") return fallback;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error("CODEX_TRAJECTORY_SOURCE_PORT must be an integer from 1 to 65535.");
  }
  return port;
}

function readSourceToken(value) {
  if (!TOKEN_PATTERN.test(value || "")) {
    throw new Error("CODEX_TRAJECTORY_SOURCE_TOKEN must be a 32 to 256 character URL-safe secret.");
  }
  return value;
}

export function resolveSourceConfig({ args, env, cwd }) {
  if (args.length > 1) {
    throw new Error("Pass one rollout JSONL path: npm run source -- /path/to/rollout.jsonl");
  }

  const configuredPath = args[0] || env.CODEX_ROLLOUT_PATH;
  if (!configuredPath) {
    throw new Error(
      "No rollout file was supplied. Run npm run dev -- /path/to/rollout.jsonl or set CODEX_ROLLOUT_PATH.",
    );
  }

  const resolvedPath = resolve(cwd, configuredPath);
  let rolloutPath;
  try {
    rolloutPath = realpathSync(resolvedPath);
  } catch {
    throw new Error(`Unable to resolve the configured rollout path ${terminalText(resolvedPath)}.`);
  }

  let isFile = false;
  try {
    isFile = statSync(rolloutPath).isFile();
  } catch {
    throw new Error(`Unable to inspect the configured rollout path ${terminalText(rolloutPath)}.`);
  }
  if (!isFile) {
    throw new Error(`The configured rollout path is not a file: ${terminalText(rolloutPath)}`);
  }

  return {
    host: SOURCE_HOST,
    port: readPort(env.CODEX_TRAJECTORY_SOURCE_PORT, DEFAULT_SOURCE_PORT),
    rolloutPath,
    sourceToken: readSourceToken(env.CODEX_TRAJECTORY_SOURCE_TOKEN),
  };
}
