#!/usr/bin/env node

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { basename } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import {
  LAUNCH_READY_HEADER,
  LAUNCH_READY_PATH,
  LAUNCH_READY_TOKEN_ENV,
  UI_HOST_ENV,
  createPrivateBrowserHandoff,
  createUiHostname,
  isLaunchToken,
  resolveDesktopOpener,
  resolveRolloutConfig,
  sanitizedOpenerEnvironment,
  selectUiPort,
  terminalError,
  terminalText,
} from "./local-launch-security.mjs";

const VIEWER_ROOT = fileURLToPath(new URL("../../../apps/web/", import.meta.url));
const requireFromViewer = createRequire(new URL("../../../apps/web/package.json", import.meta.url));
const NEXT_CLI_ENTRYPOINT = requireFromViewer.resolve("next/dist/bin/next");

function printUsage() {
  console.error("Usage: node packages/launcher/src/launch.mjs build");
  console.error("       node packages/launcher/src/launch.mjs <dev|start> [/path/to/rollout.jsonl]");
}

function spawnNext(args, environment) {
  return spawn(process.execPath, [NEXT_CLI_ENTRYPOINT, ...args], {
    stdio: "inherit",
    env: { ...environment, NEXT_TELEMETRY_DISABLED: "1" },
    cwd: VIEWER_ROOT,
  });
}

function runBuild() {
  const build = spawnNext(["build"], process.env);
  build.on("error", error => {
    console.error(terminalError(error));
    process.exitCode = 1;
  });
  build.on("exit", code => {
    process.exitCode = code ?? 1;
  });
  process.on("SIGINT", () => build.kill("SIGINT"));
  process.on("SIGTERM", () => build.kill("SIGTERM"));
}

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

async function runViewer(mode, rolloutArgument) {
  const rolloutConfig = resolveRolloutConfig({
    args: rolloutArgument ? [rolloutArgument] : [],
    env: process.env,
    cwd: process.cwd(),
  });
  const uiPort = await selectUiPort(process.env.CODEX_TRAJECTORY_UI_PORT);
  const browserToken = launchSecret("CODEX_TRAJECTORY_BROWSER_TOKEN");
  const readyToken = launchSecret(LAUNCH_READY_TOKEN_ENV);
  const uiHostname = createUiHostname();

  const appEnvironment = {
    ...process.env,
    CODEX_ROLLOUT_PATH: rolloutConfig.rolloutPath,
    CODEX_TRAJECTORY_BROWSER_TOKEN: browserToken,
    CODEX_TRAJECTORY_UI_PORT: String(uiPort),
    [UI_HOST_ENV]: uiHostname,
    [LAUNCH_READY_TOKEN_ENV]: readyToken,
    ...(mode === "dev" ? { WATCHPACK_POLLING: "true" } : {}),
  };
  const app = spawnNext([
    mode,
    "--hostname",
    "127.0.0.1",
    "--port",
    String(uiPort),
  ], appEnvironment);

  const viewerOrigin = `http://${uiHostname}:${uiPort}`;
  const viewerUrl = `${viewerOrigin}/#token=${browserToken}`;
  console.log(`Starting the viewer at ${viewerOrigin}.`);
  console.log("Reading:", terminalText(basename(rolloutConfig.rolloutPath)));

  let stopping = false;
  let finished = false;
  let requestedExitCode = 0;
  const pendingHandoffCleanups = new Set();

  function cleanupHandoffs() {
    for (const cleanup of pendingHandoffCleanups) cleanup();
    pendingHandoffCleanups.clear();
  }

  function finish(exitCode) {
    if (finished) return;
    finished = true;
    cleanupHandoffs();
    process.exit(exitCode);
  }

  function stop(exitCode = 0) {
    if (stopping) return;
    stopping = true;
    requestedExitCode = exitCode;
    cleanupHandoffs();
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

  function openViewer() {
    let handoff;
    try {
      handoff = createPrivateBrowserHandoff(viewerUrl);
    } catch (error) {
      console.error(
        "The viewer is ready, but its private browser handoff could not be created:",
        terminalError(error),
      );
      return;
    }

    pendingHandoffCleanups.add(handoff.cleanup);
    let openerSpec;
    try {
      openerSpec = resolveDesktopOpener(process.platform, process.env);
    } catch (error) {
      handoff.cleanup();
      pendingHandoffCleanups.delete(handoff.cleanup);
      console.error(
        "The viewer is ready, but no trusted desktop opener is available:",
        terminalError(error),
      );
      return;
    }

    const windows = process.platform === "win32";
    const args = windows
      ? ["-NoProfile", "-NonInteractive", "-Command", "$url = [Console]::In.ReadToEnd(); Start-Process $url"]
      : [handoff.browserUrl];
    const opener = spawn(openerSpec.command, args, {
      stdio: [windows ? "pipe" : "ignore", "ignore", "ignore"],
      env: sanitizedOpenerEnvironment(process.env, openerSpec.environmentOverrides),
      cwd: VIEWER_ROOT,
    });
    if (windows) {
      opener.stdin.on("error", () => undefined);
      opener.stdin.end(handoff.browserUrl);
    }

    function cleanupLater() {
      const timer = setTimeout(() => {
        handoff.cleanup();
        pendingHandoffCleanups.delete(handoff.cleanup);
      }, 60_000);
      timer.unref();
    }

    opener.once("error", () => {
      handoff.cleanup();
      pendingHandoffCleanups.delete(handoff.cleanup);
      console.error("The viewer is ready, but the launcher could not open a desktop browser.");
    });
    opener.once("exit", code => {
      cleanupLater();
      if (code !== 0) {
        console.error("The viewer is ready, but the desktop browser command failed.");
      }
    });
  }

  async function openViewerWhenReady() {
    for (let attempt = 0; attempt < 120 && !stopping; attempt += 1) {
      try {
        const response = await fetch(`${viewerOrigin}${LAUNCH_READY_PATH}`, {
          cache: "no-store",
          redirect: "error",
        });
        const validResponse = response.status === 204
          && response.headers.get(LAUNCH_READY_HEADER) === readyToken;
        if (validResponse) {
          console.log("Viewer ready; opening it in the default browser.");
          openViewer();
          return;
        }
      } catch {
        // The local UI is still starting.
      }
      await delay(500);
    }
    if (!stopping) console.error("The viewer did not become ready within 60 seconds.");
  }

  void openViewerWhenReady();

  app.on("close", code => {
    finish(stopping ? requestedExitCode : code ?? 1);
  });
  app.on("error", error => {
    console.error(terminalError(error));
    stop(1);
  });

  process.on("SIGINT", handleSignal);
  process.on("SIGTERM", handleSignal);
}

async function main() {
  const mode = process.argv[2];
  const rolloutArgument = process.argv[3];

  if (mode === "build" && process.argv.length === 3) {
    runBuild();
    return;
  }
  if ((mode !== "dev" && mode !== "start") || process.argv.length > 4) {
    printUsage();
    process.exitCode = 1;
    return;
  }

  await runViewer(mode, rolloutArgument);
}

try {
  await main();
} catch (error) {
  console.error(terminalError(error));
  process.exitCode = 1;
}
