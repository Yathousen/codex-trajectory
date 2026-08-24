import { randomBytes } from "node:crypto";
import { createServer as createHttpServer } from "node:http";
import {
  accessSync,
  chmodSync,
  constants as fileConstants,
  mkdtempSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";
import { pathToFileURL } from "node:url";
import {
  isLaunchToken,
  isUiHostname,
} from "@codex-trajectory/shared/launch-protocol";

export {
  LAUNCH_READY_HEADER,
  LAUNCH_READY_PATH,
  LAUNCH_READY_TOKEN_ENV,
  UI_HOST_ENV,
  isLaunchToken,
  isUiHostname,
  terminalError,
  terminalText,
} from "@codex-trajectory/shared/launch-protocol";
export { resolveRolloutConfig } from "./rollout-resolution.mjs";

const PRIVATE_DIRECTORY_MODE = 0o700;
const PRIVATE_FILE_MODE = 0o600;
const ONE_TIME_HANDOFF_LIFETIME_MS = 60_000;
const POSIX_SYSTEM_PATH = "/usr/bin:/bin";
const WINDOWS_ROOT_PATTERN = /^[A-Za-z]:\\Windows$/i;
const OPENER_ENVIRONMENT_NAMES = new Set([
  "APPDATA",
  "COMSPEC",
  "DBUS_SESSION_BUS_ADDRESS",
  "DESKTOP_SESSION",
  "DISPLAY",
  "HOME",
  "LANG",
  "LOCALAPPDATA",
  "LOGNAME",
  "PATH",
  "PATHEXT",
  "PROGRAMFILES",
  "PROGRAMFILES(X86)",
  "SYSTEMROOT",
  "TEMP",
  "TMP",
  "TMPDIR",
  "USER",
  "USERPROFILE",
  "WAYLAND_DISPLAY",
  "WINDIR",
  "XAUTHORITY",
  "XDG_CURRENT_DESKTOP",
  "XDG_RUNTIME_DIR",
]);

export function createUiHostname() {
  return `codex-${randomBytes(16).toString("hex")}.localhost`;
}

function configuredPort(value) {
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

function allocateAvailablePort() {
  return new Promise((resolvePromise, reject) => {
    const server = createServer();
    server.unref();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        server.close();
        reject(new Error("The operating system did not allocate a local UI port."));
        return;
      }
      server.close(error => error ? reject(error) : resolvePromise(address.port));
    });
  });
}

export async function selectUiPort(configuredValue) {
  return configuredPort(configuredValue) ?? await allocateAvailablePort();
}

function isExecutable(path) {
  try {
    accessSync(path, fileConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function requireExecutable(path, executableCheck) {
  if (!executableCheck(path)) {
    throw new Error(`The trusted desktop opener is unavailable at ${path}.`);
  }
  return path;
}

function windowsRoot(environment) {
  const configured = environment.SystemRoot
    ?? environment.SYSTEMROOT
    ?? environment.WINDIR;
  if (typeof configured !== "string") {
    throw new Error("Windows did not provide a trusted system root for the desktop opener.");
  }

  const normalized = win32.resolve(configured);
  if (!WINDOWS_ROOT_PATTERN.test(normalized)) {
    throw new Error("The Windows system root must be a drive-root Windows directory.");
  }
  return normalized;
}

function windowsEnvironmentOverrides(root) {
  const system32 = win32.join(root, "System32");
  return {
    COMSPEC: win32.join(system32, "cmd.exe"),
    PATH: [
      system32,
      root,
      win32.join(system32, "Wbem"),
      win32.join(system32, "WindowsPowerShell", "v1.0"),
    ].join(";"),
    PATHEXT: ".COM;.EXE;.BAT;.CMD",
    SYSTEMROOT: root,
    SystemRoot: root,
    WINDIR: root,
  };
}

export function resolveDesktopOpener(platform, environment, executableCheck = isExecutable) {
  if (platform === "darwin") {
    return {
      command: requireExecutable("/usr/bin/open", executableCheck),
      environmentOverrides: { PATH: POSIX_SYSTEM_PATH },
    };
  }

  if (platform === "win32") {
    const root = windowsRoot(environment);
    const command = win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    return {
      command: requireExecutable(command, executableCheck),
      environmentOverrides: windowsEnvironmentOverrides(root),
    };
  }

  const command = ["/usr/bin/xdg-open", "/bin/xdg-open"]
    .find(candidate => executableCheck(candidate));
  if (!command) {
    throw new Error("No trusted xdg-open executable is available in a system directory.");
  }
  return {
    command,
    environmentOverrides: { PATH: POSIX_SYSTEM_PATH },
  };
}

function validateViewerUrl(value) {
  const url = new URL(value);
  const token = new URLSearchParams(url.hash.slice(1)).get("token");
  const valid = url.protocol === "http:"
    && isUiHostname(url.hostname)
    && url.username === ""
    && url.password === ""
    && url.pathname === "/"
    && url.search === ""
    && isLaunchToken(token);
  if (!valid) throw new Error("The browser handoff URL is invalid.");
  return url.href;
}

function redirectDocument(viewerUrl) {
  const serializedUrl = JSON.stringify(viewerUrl).replace(/</g, "\\u003c");
  return `<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>Opening Codex Trajectory</title><script>location.replace(${serializedUrl})</script>`;
}

function removeIfPresent(path, operation) {
  try {
    operation(path);
  } catch (error) {
    const missing = error instanceof Error
      && Reflect.has(error, "code")
      && error.code === "ENOENT";
    if (!missing) throw error;
  }
}

export function createPrivateBrowserHandoff(value) {
  const viewerUrl = validateViewerUrl(value);
  const directoryPath = mkdtempSync(join(tmpdir(), "codex-trajectory-browser-"));
  chmodSync(directoryPath, PRIVATE_DIRECTORY_MODE);
  const filePath = join(directoryPath, "open.html");
  writeFileSync(filePath, redirectDocument(viewerUrl), {
    encoding: "utf8",
    flag: "wx",
    mode: PRIVATE_FILE_MODE,
  });

  let cleaned = false;
  return {
    browserUrl: pathToFileURL(filePath).href,
    directoryPath,
    filePath,
    cleanup() {
      if (cleaned) return;
      cleaned = true;
      removeIfPresent(filePath, unlinkSync);
      removeIfPresent(directoryPath, rmdirSync);
    },
  };
}

export function createOneTimeBrowserHandoff(
  value,
  lifetimeMilliseconds = ONE_TIME_HANDOFF_LIFETIME_MS,
) {
  const viewerUrl = validateViewerUrl(value);
  const pathToken = randomBytes(32).toString("base64url");

  return new Promise((resolvePromise, reject) => {
    let cleaned = false;
    let consumed = false;
    let expirationTimer;
    const server = createHttpServer((request, response) => {
      const address = server.address();
      const expectedHost = address && typeof address !== "string"
        ? `127.0.0.1:${address.port}`
        : "";
      const localRequest = request.socket.remoteAddress === "127.0.0.1"
        || request.socket.remoteAddress === "::ffff:127.0.0.1";
      const validRequest = !consumed
        && localRequest
        && request.method === "GET"
        && request.headers.host === expectedHost
        && request.url === `/open/${pathToken}`;

      if (!validRequest) {
        response.writeHead(consumed ? 410 : 404, {
          "Cache-Control": "no-store",
          "Content-Type": "text/plain; charset=utf-8",
        });
        response.end("Codex Trajectory handoff unavailable.\n");
        return;
      }

      consumed = true;
      response.writeHead(302, {
        "Cache-Control": "no-store",
        Connection: "close",
        Location: viewerUrl,
        "Referrer-Policy": "no-referrer",
      });
      response.end();
      response.once("finish", cleanup);
    });

    function cleanup() {
      if (cleaned) return;
      cleaned = true;
      if (expirationTimer) clearTimeout(expirationTimer);
      server.close();
    }

    server.unref();
    server.once("error", error => {
      cleanup();
      reject(error);
    });
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        cleanup();
        reject(new Error("The operating system did not allocate a handoff port."));
        return;
      }
      expirationTimer = setTimeout(cleanup, lifetimeMilliseconds);
      expirationTimer.unref();
      resolvePromise({
        browserUrl: `http://127.0.0.1:${address.port}/open/${pathToken}`,
        cleanup,
      });
    });
  });
}

export function sanitizedOpenerEnvironment(environment, overrides = {}) {
  const result = {};
  const overriddenNames = new Set(Object.keys(overrides).map(name => name.toUpperCase()));
  for (const [name, value] of Object.entries(environment)) {
    const normalizedName = name.toUpperCase();
    if (!overriddenNames.has(normalizedName)
      && (OPENER_ENVIRONMENT_NAMES.has(normalizedName) || normalizedName.startsWith("LC_"))) {
      result[name] = value;
    }
  }
  return { ...result, ...overrides };
}
