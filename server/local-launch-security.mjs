import { randomBytes } from "node:crypto";
import {
  accessSync,
  chmodSync,
  constants as fileConstants,
  mkdtempSync,
  realpathSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve, win32 } from "node:path";
import { pathToFileURL } from "node:url";

export const LAUNCH_READY_PATH = "/api/ready";
export const LAUNCH_READY_HEADER = "x-codex-trajectory-ready";
export const LAUNCH_READY_TOKEN_ENV = "CODEX_TRAJECTORY_READY_TOKEN";
export const UI_HOST_ENV = "CODEX_TRAJECTORY_UI_HOST";

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,256}$/;
const UI_HOST_PATTERN = /^codex-[a-f0-9]{32}\.localhost$/;
const PRIVATE_DIRECTORY_MODE = 0o700;
const PRIVATE_FILE_MODE = 0o600;
const POSIX_SYSTEM_PATH = "/usr/bin:/bin";
const WINDOWS_ROOT_PATTERN = /^[A-Za-z]:\\Windows$/i;
const UNSAFE_TERMINAL_CHARACTERS = /[\u007f-\u009f\u2028\u2029\p{Cf}]/gu;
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

export function isLaunchToken(value) {
  return TOKEN_PATTERN.test(value || "");
}

export function createUiHostname() {
  return `codex-${randomBytes(16).toString("hex")}.localhost`;
}

export function isUiHostname(value) {
  return UI_HOST_PATTERN.test(value || "");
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

export function terminalText(value) {
  return JSON.stringify(String(value)).replace(
    UNSAFE_TERMINAL_CHARACTERS,
    character => `\\u${character.codePointAt(0).toString(16).padStart(4, "0")}`,
  );
}

export function terminalError(error) {
  return terminalText(error instanceof Error ? error.message : String(error));
}

export function resolveRolloutConfig({ args, env, cwd }) {
  if (args.length > 1) {
    throw new Error("Pass one rollout JSONL path: npm run dev -- /path/to/rollout.jsonl");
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

  return { rolloutPath };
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
