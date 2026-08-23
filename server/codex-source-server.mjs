import process from "node:process";
import { basename } from "node:path";
import { resolveSourceConfig } from "./source-config.mjs";
import { createCodexSourceServer } from "./source-server.mjs";
import { terminalError, terminalText } from "./terminal-text.mjs";

try {
  const config = resolveSourceConfig({
    args: process.argv.slice(2),
    env: process.env,
    cwd: process.cwd(),
  });
  const server = createCodexSourceServer({
    rolloutPath: config.rolloutPath,
    sourceToken: config.sourceToken,
  });

  server.on("error", error => {
    console.error("Unable to start the Codex trajectory source:", terminalError(error));
    process.exitCode = 1;
  });
  server.listen(config.port, config.host, () => {
    console.log("Codex trajectory source is ready.");
    console.log("Reading:", terminalText(basename(config.rolloutPath)));
  });

  process.on("SIGINT", () => server.close(() => process.exit(0)));
  process.on("SIGTERM", () => server.close(() => process.exit(0)));
} catch (error) {
  console.error(terminalError(error));
  process.exitCode = 1;
}
