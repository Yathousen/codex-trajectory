#!/usr/bin/env node

import { spawn } from "node:child_process";
import { existsSync, realpathSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const REPOSITORY_ROOT = resolve(fileURLToPath(new URL("../", import.meta.url)));
const PLUGIN_NAME = "trajectory";
const MARKETPLACE_NAME = "codex-trajectory";
const MARKETPLACE_ROOT = join(REPOSITORY_ROOT, "dist/plugin-marketplace");
const MARKETPLACE_MANIFEST = join(MARKETPLACE_ROOT, ".agents/plugins/marketplace.json");
const PACKAGED_PLUGIN_ROOT = join(MARKETPLACE_ROOT, "plugins", PLUGIN_NAME);
const PACKAGE_SCRIPT = join(REPOSITORY_ROOT, "scripts/package-plugin.mjs");
const CODEX_ROOT = process.env.CODEX_HOME
  ? resolve(process.cwd(), process.env.CODEX_HOME)
  : join(homedir(), ".codex");
const PLUGIN_CREATOR_SCRIPTS = join(CODEX_ROOT, "skills/.system/plugin-creator/scripts");
const READ_MARKETPLACE_NAME = join(PLUGIN_CREATOR_SCRIPTS, "read_marketplace_name.py");
const UPDATE_CACHEBUSTER = join(PLUGIN_CREATOR_SCRIPTS, "update_plugin_cachebuster.py");

function run(command, args, captureOutput = false) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      cwd: REPOSITORY_ROOT,
      env: process.env,
      stdio: captureOutput ? ["ignore", "pipe", "pipe"] : "inherit",
    });
    let stdout = "";
    let stderr = "";

    if (captureOutput) {
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", chunk => {
        stdout += chunk;
      });
      child.stderr.on("data", chunk => {
        stderr += chunk;
      });
    }

    child.once("error", reject);
    child.once("exit", code => {
      if (code === 0) {
        resolvePromise(stdout);
        return;
      }
      const details = stderr.trim() || stdout.trim();
      reject(new Error(details || `${command} exited with code ${code ?? 1}.`));
    });
  });
}

function requireFile(path, description) {
  if (!existsSync(path)) throw new Error(`${description} is unavailable: ${path}`);
}

function parseMarketplaceList(output) {
  let payload;
  try {
    payload = JSON.parse(output);
  } catch {
    throw new Error("Unable to parse the configured marketplace list.");
  }
  if (!Array.isArray(payload.marketplaces)) {
    throw new Error("The configured marketplace list has an unexpected shape.");
  }
  return payload.marketplaces;
}

function sameDirectory(firstPath, secondPath) {
  try {
    return realpathSync(firstPath) === realpathSync(secondPath);
  } catch {
    return resolve(firstPath) === resolve(secondPath);
  }
}

async function readMarketplaceName() {
  const output = await run(
    "python3",
    [READ_MARKETPLACE_NAME, "--marketplace-path", MARKETPLACE_MANIFEST],
    true,
  );
  return output.trim();
}

async function ensureMarketplaceConfigured(marketplaceName) {
  const output = await run("codex", ["plugin", "marketplace", "list", "--json"], true);
  const marketplace = parseMarketplaceList(output)
    .find(candidate => candidate.name === marketplaceName);

  if (!marketplace) {
    await run("codex", ["plugin", "marketplace", "add", MARKETPLACE_ROOT]);
    return;
  }
  if (!sameDirectory(marketplace.root, MARKETPLACE_ROOT)) {
    throw new Error(
      `Marketplace ${marketplaceName} is already configured from a different directory: ${marketplace.root}`,
    );
  }
}

async function main() {
  requireFile(READ_MARKETPLACE_NAME, "The plugin-creator marketplace helper");
  requireFile(UPDATE_CACHEBUSTER, "The plugin-creator cachebuster helper");

  await run(process.execPath, [PACKAGE_SCRIPT]);

  const marketplaceName = await readMarketplaceName();
  if (marketplaceName !== MARKETPLACE_NAME) {
    throw new Error(
      `Expected marketplace ${MARKETPLACE_NAME}, but the package declares ${marketplaceName}.`,
    );
  }

  await run("python3", [UPDATE_CACHEBUSTER, PACKAGED_PLUGIN_ROOT]);
  await ensureMarketplaceConfigured(marketplaceName);
  await run("codex", ["plugin", "add", `${PLUGIN_NAME}@${marketplaceName}`]);

  const manifest = JSON.parse(
    readFileSync(join(PACKAGED_PLUGIN_ROOT, ".codex-plugin/plugin.json"), "utf8"),
  );
  console.log(`Installed ${PLUGIN_NAME}@${marketplaceName} (${manifest.version}).`);
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
