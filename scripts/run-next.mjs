import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import process from "node:process";

const nextCli = fileURLToPath(new URL("../node_modules/next/dist/bin/next", import.meta.url));
const child = spawn(process.execPath, [nextCli, ...process.argv.slice(2)], {
  stdio: "inherit",
  env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1" },
});

child.on("error", error => {
  console.error(error);
  process.exitCode = 1;
});
child.on("exit", code => {
  process.exitCode = code ?? 1;
});

process.on("SIGINT", () => child.kill("SIGINT"));
process.on("SIGTERM", () => child.kill("SIGTERM"));
