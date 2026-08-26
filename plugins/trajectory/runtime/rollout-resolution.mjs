import {
  accessSync,
  constants as fileConstants,
  readdirSync,
  realpathSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { terminalText } from "@codex-trajectory/shared/launch-protocol";

const TASK_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

function validateRolloutPath(configuredPath, cwd) {
  const resolvedPath = resolve(cwd, configuredPath);
  let rolloutPath;
  try {
    rolloutPath = realpathSync(resolvedPath);
  } catch {
    throw new Error(`Unable to resolve the configured rollout path ${terminalText(resolvedPath)}.`);
  }

  try {
    if (!statSync(rolloutPath).isFile()) {
      throw new Error(`The configured rollout path is not a file: ${terminalText(rolloutPath)}`);
    }
    accessSync(rolloutPath, fileConstants.R_OK);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("The configured rollout path")) {
      throw error;
    }
    throw new Error(`The configured rollout path is not readable: ${terminalText(rolloutPath)}`);
  }

  return rolloutPath;
}

function sessionsRoot(environment, cwd) {
  const codexHome = environment.CODEX_HOME
    ? resolve(cwd, environment.CODEX_HOME)
    : join(homedir(), ".codex");
  const configuredRoot = join(codexHome, "sessions");

  let root;
  try {
    root = realpathSync(configuredRoot);
  } catch {
    throw new Error("The Codex sessions directory is unavailable for this task.");
  }

  try {
    if (!statSync(root).isDirectory()) {
      throw new Error("The Codex sessions path is not a directory.");
    }
  } catch (error) {
    if (error instanceof Error && error.message === "The Codex sessions path is not a directory.") {
      throw error;
    }
    throw new Error("The Codex sessions directory could not be inspected.");
  }

  return root;
}

function isInsideDirectory(root, candidate) {
  const pathFromRoot = relative(root, candidate);
  return pathFromRoot === ""
    || (!isAbsolute(pathFromRoot)
      && pathFromRoot !== ".."
      && !pathFromRoot.startsWith(`..${sep}`));
}

function findTaskRollouts(root, taskId) {
  const suffix = `-${taskId}.jsonl`;
  const directories = [root];
  const matches = [];

  while (directories.length > 0) {
    const directory = directories.pop();
    const entries = readdirSync(directory, { withFileTypes: true });
    for (const entry of entries) {
      const entryPath = join(directory, entry.name);
      if (entry.isDirectory()) {
        directories.push(entryPath);
        continue;
      }
      if (entry.isFile() && entry.name.startsWith("rollout-") && entry.name.endsWith(suffix)) {
        matches.push(entryPath);
      }
    }
  }

  return matches;
}

function resolveTaskRollout(environment, cwd) {
  const taskId = environment.CODEX_SESSION_ID || environment.CODEX_THREAD_ID;
  if (!taskId) {
    throw new Error(
      "No rollout file or Codex task identifier is available. Invoke /trajectory from a Codex task or set CODEX_ROLLOUT_PATH.",
    );
  }
  if (!TASK_ID_PATTERN.test(taskId)) {
    throw new Error("The current Codex task identifier is invalid.");
  }

  const root = sessionsRoot(environment, cwd);
  let matches;
  try {
    matches = findTaskRollouts(root, taskId);
  } catch {
    throw new Error("The Codex sessions directory could not be searched.");
  }

  if (matches.length === 0) {
    throw new Error("No rollout file matches the current Codex task.");
  }
  if (matches.length > 1) {
    throw new Error("Multiple rollout files match the current Codex task.");
  }

  const rolloutPath = validateRolloutPath(matches[0], cwd);
  if (!isInsideDirectory(root, rolloutPath)) {
    throw new Error("The matched rollout resolves outside the Codex sessions directory.");
  }
  return rolloutPath;
}

export function resolveRolloutConfig({ args, env, cwd }) {
  if (args.length > 1) {
    throw new Error("Pass one rollout JSONL path.");
  }

  const configuredPath = args[0] || env.CODEX_ROLLOUT_PATH;
  const rolloutPath = configuredPath
    ? validateRolloutPath(configuredPath, cwd)
    : resolveTaskRollout(env, cwd);

  return { rolloutPath };
}
