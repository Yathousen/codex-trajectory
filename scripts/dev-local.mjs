import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import process from "node:process";
import {
  LAUNCH_READY_HEADER,
  LAUNCH_READY_PATH,
  LAUNCH_READY_TOKEN_ENV,
  UI_HOST_ENV,
  createUiHostname,
  isLaunchToken,
  selectSourcePort,
  selectUiPort,
} from "../server/launch-protocol.mjs";
import {
  createPrivateBrowserHandoff,
  sanitizedOpenerEnvironment,
} from "../server/private-browser-handoff.mjs";
import { resolveDesktopOpener } from "../server/desktop-opener.mjs";
import {
  NEXT_RUNNER_ENTRYPOINT,
  resolveCallerPath,
  SOURCE_SERVER_ENTRYPOINT,
  VIEWER_ROOT,
} from "../server/launcher-paths.mjs";
import { terminalError } from "../server/terminal-text.mjs";

const mode = process.argv[2];
const rolloutPath = process.argv[3];
const nextMode = mode === "start" || mode === "dev" ? mode : null;

if (!nextMode || process.argv.length > 4) {
  console.error("Usage: node scripts/dev-local.mjs <dev|start> [/path/to/rollout.jsonl]");
  process.exit(1);
}

let uiPort;
let sourcePort;
try {
  uiPort = await selectUiPort(process.env.CODEX_TRAJECTORY_UI_PORT);
  sourcePort = await selectSourcePort(process.env.CODEX_TRAJECTORY_SOURCE_PORT, uiPort);
} catch (error) {
  console.error(terminalError(error));
  process.exit(1);
}

function launchSecret(name) {
  const configured = process.env[name];
  if (configured) {
    if (!isLaunchToken(configured)) {
      console.error(`${name} must be a 32 to 256 character URL-safe secret.`);
      process.exit(1);
    }
    return configured;
  }
  return randomBytes(32).toString("base64url");
}

const browserToken = launchSecret("CODEX_TRAJECTORY_BROWSER_TOKEN");
const sourceToken = launchSecret("CODEX_TRAJECTORY_SOURCE_TOKEN");
const readyToken = launchSecret(LAUNCH_READY_TOKEN_ENV);
const uiHostname = createUiHostname();

const callerCwd = process.cwd();
const resolvedRolloutPath = resolveCallerPath(
  rolloutPath || process.env.CODEX_ROLLOUT_PATH,
  callerCwd,
);
const sourceArgs = [SOURCE_SERVER_ENTRYPOINT];
if (rolloutPath && resolvedRolloutPath) sourceArgs.push(resolvedRolloutPath);
const sourceEnvironment = {
  ...process.env,
  CODEX_TRAJECTORY_SOURCE_PORT: String(sourcePort),
  CODEX_TRAJECTORY_SOURCE_TOKEN: sourceToken,
  ...(!rolloutPath && resolvedRolloutPath ? { CODEX_ROLLOUT_PATH: resolvedRolloutPath } : {}),
};
delete sourceEnvironment.CODEX_TRAJECTORY_BROWSER_TOKEN;
delete sourceEnvironment[LAUNCH_READY_TOKEN_ENV];
delete sourceEnvironment[UI_HOST_ENV];
if (rolloutPath) delete sourceEnvironment.CODEX_ROLLOUT_PATH;
const appEnvironment = {
  ...process.env,
  CODEX_TRAJECTORY_BROWSER_TOKEN: browserToken,
  CODEX_TRAJECTORY_SOURCE_PORT: String(sourcePort),
  CODEX_TRAJECTORY_SOURCE_TOKEN: sourceToken,
  CODEX_TRAJECTORY_UI_PORT: String(uiPort),
  [UI_HOST_ENV]: uiHostname,
  [LAUNCH_READY_TOKEN_ENV]: readyToken,
  ...(mode === "dev" ? { WATCHPACK_POLLING: "true" } : {}),
};
delete appEnvironment.CODEX_ROLLOUT_PATH;
const children = [
  spawn(process.execPath, sourceArgs, {
    stdio: "inherit",
    env: sourceEnvironment,
    cwd: VIEWER_ROOT,
  }),
  spawn(process.execPath, [
    NEXT_RUNNER_ENTRYPOINT,
    nextMode,
    "--hostname",
    "127.0.0.1",
    "--port",
    String(uiPort),
  ], {
    stdio: "inherit",
    env: appEnvironment,
    cwd: VIEWER_ROOT,
  }),
];

const viewerOrigin = `http://${uiHostname}:${uiPort}`;
const viewerUrl = `${viewerOrigin}/#token=${browserToken}`;
console.log(`Starting the viewer at ${viewerOrigin}.`);

let stopping = false;
const pendingHandoffCleanups = new Set();

function stop(exitCode = 0) {
  if (stopping) return;
  stopping = true;
  for (const cleanup of pendingHandoffCleanups) cleanup();
  pendingHandoffCleanups.clear();
  for (const child of children) {
    if (!child.killed) child.kill("SIGTERM");
  }
  setTimeout(() => process.exit(exitCode), 250).unref();
}

function delay(milliseconds) {
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}

function openViewer(url) {
  let handoff;
  try {
    handoff = createPrivateBrowserHandoff(url);
  } catch (error) {
    console.error("The viewer is ready, but its private browser handoff could not be created:", terminalError(error));
    return;
  }

  pendingHandoffCleanups.add(handoff.cleanup);
  let openerSpec;
  try {
    openerSpec = resolveDesktopOpener(process.platform, process.env);
  } catch (error) {
    handoff.cleanup();
    pendingHandoffCleanups.delete(handoff.cleanup);
    console.error("The viewer is ready, but no trusted desktop opener is available:", terminalError(error));
    return;
  }

  let args;
  let input;
  if (process.platform === "darwin") {
    args = [handoff.browserUrl];
  } else if (process.platform === "win32") {
    args = ["-NoProfile", "-NonInteractive", "-Command", "$url = [Console]::In.ReadToEnd(); Start-Process $url"];
    input = handoff.browserUrl;
  } else {
    args = [handoff.browserUrl];
  }

  const opener = spawn(openerSpec.command, args, {
    stdio: [input === undefined ? "ignore" : "pipe", "ignore", "ignore"],
    env: sanitizedOpenerEnvironment(process.env, openerSpec.environmentOverrides),
    cwd: VIEWER_ROOT,
  });
  if (input !== undefined) {
    opener.stdin.on("error", () => undefined);
    opener.stdin.end(input);
  }

  const cleanupLater = () => {
    const timer = setTimeout(() => {
      handoff.cleanup();
      pendingHandoffCleanups.delete(handoff.cleanup);
    }, 60_000);
    timer.unref();
  };
  opener.once("error", () => {
    handoff.cleanup();
    pendingHandoffCleanups.delete(handoff.cleanup);
    console.error("The viewer is ready, but the launcher could not open a desktop browser.");
  });
  opener.once("exit", code => {
    cleanupLater();
    if (code !== 0) console.error("The viewer is ready, but the desktop browser command failed.");
  });
}

async function openViewerWhenReady() {
  for (let attempt = 0; attempt < 120 && !stopping; attempt += 1) {
    try {
      const response = await fetch(`${viewerOrigin}${LAUNCH_READY_PATH}`, {
        cache: "no-store",
        redirect: "error",
      });
      if (response.status === 204 && response.headers.get(LAUNCH_READY_HEADER) === readyToken) {
        console.log("Viewer ready; opening it in the default browser.");
        openViewer(viewerUrl);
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

for (const child of children) {
  child.on("exit", code => {
    if (!stopping) stop(code ?? 1);
  });
  child.on("error", error => {
    console.error(terminalError(error));
    stop(1);
  });
}

process.on("SIGINT", () => stop(0));
process.on("SIGTERM", () => stop(0));
