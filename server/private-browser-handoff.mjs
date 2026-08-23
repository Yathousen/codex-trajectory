import {
  chmodSync,
  mkdtempSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { isUiHostname } from "./launch-protocol.mjs";

const VIEWER_TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,256}$/;
const PRIVATE_DIRECTORY_MODE = 0o700;
const PRIVATE_FILE_MODE = 0o600;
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

function validateViewerUrl(value) {
  const url = new URL(value);
  const token = new URLSearchParams(url.hash.slice(1)).get("token");
  const valid = url.protocol === "http:"
    && isUiHostname(url.hostname)
    && url.username === ""
    && url.password === ""
    && url.pathname === "/"
    && url.search === ""
    && VIEWER_TOKEN_PATTERN.test(token || "");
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
    if (!(error instanceof Error) || !Reflect.has(error, "code") || error.code !== "ENOENT") throw error;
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
