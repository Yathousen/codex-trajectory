import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const VIEWER_ROOT = fileURLToPath(new URL("../", import.meta.url));
export const SOURCE_SERVER_ENTRYPOINT = fileURLToPath(
  new URL("./codex-source-server.mjs", import.meta.url),
);
export const NEXT_RUNNER_ENTRYPOINT = fileURLToPath(
  new URL("../scripts/run-next.mjs", import.meta.url),
);

export function resolveCallerPath(value, callerCwd) {
  return value ? resolve(callerCwd, value) : value;
}
