#!/usr/bin/env node

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { basename, dirname } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import {
  LAUNCH_READY_HEADER,
  LAUNCH_READY_PATH,
  LAUNCH_READY_TOKEN_ENV,
  UI_HOST_ENV,
  createOneTimeBrowserHandoff,
  createUiHostname,
  isLaunchToken,
  resolveRolloutConfig,
  selectUiPort,
  terminalError,
  terminalText,
} from "./local-launch-security.mjs";

const SERVER_ENTRYPOINT = fileURLToPath(
  new URL("./server/apps/web/server.js", import.meta.url),
);
const SERVER_DIRECTORY = dirname(SERVER_ENTRYPOINT);
const READINESS_ATTEMPTS = 120;
const READINESS_DELAY_MS = 500;

function launchSecret(name) {
  const configured = process.env[name];
  if (configured) {
    if (!isLaunchToken(configured)) {
      throw new Error(`${name} must be a 32 to 256 character URL-safe secret.`);
    }
    return configured;
  }
  return randomBytes(32).toString("base64url");
}

function delay(milliseconds) {
  return new Promise(resolvePromise => setTimeout(resolvePromise, milliseconds));
}

async function runViewer(rolloutArgument) {
  if (!existsSync(SERVER_ENTRYPOINT)) {
    throw new Error("The embedded Codex Trajectory server is missing. Rebuild the plugin package.");
  }

  const rolloutConfig = resolveRolloutConfig({
    args: rolloutArgument ? [rolloutArgument] : [],
    env: process.env,
    cwd: process.cwd(),
  });
  const uiPort = await selectUiPort(process.env.CODEX_TRAJECTORY_UI_PORT);
  const browserToken = launchSecret("CODEX_TRAJECTORY_BROWSER_TOKEN");
  const readyToken = launchSecret(LAUNCH_READY_TOKEN_ENV);
  const uiHostname = createUiHostname();
  const viewerOrigin = `http://${uiHostname}:${uiPort}`;
  const readinessOrigin = `http://127.0.0.1:${uiPort}`;
  const viewerUrl = `${viewerOrigin}/#token=${browserToken}`;

  const app = spawn(process.execPath, [SERVER_ENTRYPOINT], {
    stdio: "inherit",
    cwd: SERVER_DIRECTORY,
    env: {
      ...process.env,
      HOSTNAME: "127.0.0.1",
      NEXT_TELEMETRY_DISABLED: "1",
      PORT: String(uiPort),
      CODEX_ROLLOUT_PATH: rolloutConfig.rolloutPath,
      CODEX_TRAJECTORY_BROWSER_TOKEN: browserToken,
      CODEX_TRAJECTORY_UI_PORT: String(uiPort),
      [UI_HOST_ENV]: uiHostname,
      [LAUNCH_READY_TOKEN_ENV]: readyToken,
    },
  });

  console.log("Starting the embedded Codex Trajectory viewer.");
  console.log("Reading:", terminalText(basename(rolloutConfig.rolloutPath)));

  let stopping = false;
  let finished = false;
  let requestedExitCode = 0;
  let handoffCleanup;

  function cleanupHandoff() {
    if (!handoffCleanup) return;
    handoffCleanup();
    handoffCleanup = undefined;
  }

  function finish(exitCode) {
    if (finished) return;
    finished = true;
    cleanupHandoff();
    process.exit(exitCode);
  }

  function stop(exitCode = 0) {
    if (stopping) return;
    stopping = true;
    requestedExitCode = exitCode;
    cleanupHandoff();
    if (app.exitCode !== null || app.signalCode !== null) {
      finish(exitCode);
      return;
    }
    app.kill("SIGTERM");
  }

  function handleSignal() {
    if (stopping) {
      if (app.exitCode === null && app.signalCode === null) app.kill("SIGKILL");
      return;
    }
    stop(0);
  }

  async function publishHandoffWhenReady() {
    for (let attempt = 0; attempt < READINESS_ATTEMPTS && !stopping; attempt += 1) {
      try {
        const response = await fetch(`${readinessOrigin}${LAUNCH_READY_PATH}`, {
          cache: "no-store",
          redirect: "error",
        });
        const validResponse = response.status === 204
          && response.headers.get(LAUNCH_READY_HEADER) === readyToken;
        if (validResponse) {
          const handoff = await createOneTimeBrowserHandoff(viewerUrl);
          handoffCleanup = handoff.cleanup;
          console.log(`CODEX_TRAJECTORY_HANDOFF=${handoff.browserUrl}`);
          return;
        }
      } catch {
        // The embedded UI is still starting.
      }
      await delay(READINESS_DELAY_MS);
    }

    if (!stopping) {
      console.error("The embedded viewer did not become ready within 60 seconds.");
      stop(1);
    }
  }

  app.on("close", code => {
    finish(stopping ? requestedExitCode : code ?? 1);
  });
  app.on("error", error => {
    console.error(terminalError(error));
    stop(1);
  });
  process.on("SIGINT", handleSignal);
  process.on("SIGTERM", handleSignal);

  void publishHandoffWhenReady().catch(error => {
    console.error(terminalError(error));
    stop(1);
  });
}

async function main() {
  const rolloutArguments = process.argv.slice(2);
  if (rolloutArguments.length > 1) {
    throw new Error("Pass at most one rollout JSONL path.");
  }
  await runViewer(rolloutArguments[0]);
}

try {
  await main();
} catch (error) {
  console.error(terminalError(error));
  process.exitCode = 1;
}
