import { accessSync, constants as fileConstants } from "node:fs";
import { win32 } from "node:path";

const POSIX_SYSTEM_PATH = "/usr/bin:/bin";
const WINDOWS_ROOT_PATTERN = /^[A-Za-z]:\\Windows$/i;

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
