#!/usr/bin/env node

import { spawn } from "node:child_process";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const REPOSITORY_ROOT = resolve(fileURLToPath(new URL("../", import.meta.url)));
const PLUGIN_NAME = "trajectory";
const MARKETPLACE_NAME = "codex-trajectory";
const WEB_ROOT = join(REPOSITORY_ROOT, "apps/web");
const STANDALONE_ROOT = join(WEB_ROOT, ".next/standalone");
const STATIC_ROOT = join(WEB_ROOT, ".next/static");
const SOURCE_PLUGIN_ROOT = join(REPOSITORY_ROOT, "plugins", PLUGIN_NAME);
const MARKETPLACE_ROOT = join(REPOSITORY_ROOT, "dist/plugin-marketplace");
const PACKAGED_PLUGIN_ROOT = join(MARKETPLACE_ROOT, "plugins", PLUGIN_NAME);
const RUNTIME_ROOT = join(PACKAGED_PLUGIN_ROOT, "runtime");
const SERVER_ROOT = join(RUNTIME_ROOT, "server");
const TEXT_EXTENSIONS = new Set([
  ".cjs",
  ".css",
  ".html",
  ".js",
  ".json",
  ".map",
  ".md",
  ".mjs",
  ".txt",
  ".yaml",
  ".yml",
]);

function run(command, args, cwd = REPOSITORY_ROOT) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, { cwd, env: process.env, stdio: "inherit" });
    child.once("error", reject);
    child.once("exit", code => {
      if (code === 0) resolvePromise();
      else reject(new Error(`${command} exited with code ${code ?? 1}.`));
    });
  });
}

function copy(source, destination) {
  cpSync(source, destination, {
    dereference: true,
    force: true,
    recursive: true,
  });
}

function copyFile(source, destination) {
  mkdirSync(dirname(destination), { recursive: true });
  cpSync(source, destination, { force: true });
}

function allPaths(root) {
  const paths = [];
  const pending = [root];
  while (pending.length > 0) {
    const current = pending.pop();
    paths.push(current);
    const stat = lstatSync(current);
    if (!stat.isDirectory()) continue;
    for (const entry of readdirSync(current)) pending.push(join(current, entry));
  }
  return paths;
}

function assertNoSharpUsage() {
  const manifest = JSON.parse(readFileSync(join(WEB_ROOT, "package.json"), "utf8"));
  if (manifest.dependencies?.sharp || manifest.devDependencies?.sharp) {
    throw new Error("The web application directly depends on sharp, so it cannot be pruned.");
  }

  const sourceRoot = join(WEB_ROOT, "src");
  for (const path of allPaths(sourceRoot)) {
    if (!lstatSync(path).isFile() || !/[.][cm]?[jt]sx?$/.test(path)) continue;
    const source = readFileSync(path, "utf8");
    if (/\b(?:from|import\s*\()\s*["']sharp["']|\brequire\s*\(\s*["']sharp["']/.test(source)) {
      throw new Error("The web application imports sharp, so it cannot be pruned.");
    }
  }
}

function pruneOptionalImagePackages(root) {
  const nodeModulesRoots = allPaths(root).filter(path => (
    lstatSync(path).isDirectory() && basename(path) === "node_modules"
  ));
  for (const path of nodeModulesRoots) {
    rmSync(join(path, "sharp"), { force: true, recursive: true });
    rmSync(join(path, "@img"), { force: true, recursive: true });
  }
}

function scrubBuildPaths(root) {
  for (const path of allPaths(root)) {
    if (!lstatSync(path).isFile() || !TEXT_EXTENSIONS.has(extname(path).toLowerCase())) continue;
    const contents = readFileSync(path, "utf8");
    if (!contents.includes(REPOSITORY_ROOT)) continue;
    writeFileSync(path, contents.replaceAll(REPOSITORY_ROOT, "."));
  }
}

function writeMarketplace() {
  const manifest = JSON.parse(
    readFileSync(join(PACKAGED_PLUGIN_ROOT, ".codex-plugin/plugin.json"), "utf8"),
  );
  if (manifest.name !== PLUGIN_NAME) {
    throw new Error(`The packaged plugin name must be ${PLUGIN_NAME}.`);
  }
  const marketplace = {
    name: MARKETPLACE_NAME,
    interface: {
      displayName: manifest.interface.displayName,
    },
    plugins: [
      {
        name: manifest.name,
        source: {
          source: "local",
          path: `./plugins/${manifest.name}`,
        },
        policy: {
          installation: "AVAILABLE",
          authentication: "ON_INSTALL",
        },
        category: manifest.interface.category,
      },
    ],
  };
  const marketplacePath = join(MARKETPLACE_ROOT, ".agents/plugins/marketplace.json");
  mkdirSync(dirname(marketplacePath), { recursive: true });
  writeFileSync(marketplacePath, `${JSON.stringify(marketplace, null, 2)}\n`);
}

function assembleArtifact() {
  if (!existsSync(STANDALONE_ROOT) || !existsSync(STATIC_ROOT)) {
    throw new Error("The Next.js standalone build is incomplete.");
  }

  rmSync(MARKETPLACE_ROOT, { force: true, recursive: true });
  mkdirSync(MARKETPLACE_ROOT, { recursive: true });
  copy(SOURCE_PLUGIN_ROOT, PACKAGED_PLUGIN_ROOT);
  copy(STANDALONE_ROOT, SERVER_ROOT);
  copy(STATIC_ROOT, join(SERVER_ROOT, "apps/web/.next/static"));

  const publicRoot = join(WEB_ROOT, "public");
  if (existsSync(publicRoot)) copy(publicRoot, join(SERVER_ROOT, "apps/web/public"));

  copyFile(
    join(REPOSITORY_ROOT, "packages/launcher/src/plugin-launch.mjs"),
    join(RUNTIME_ROOT, "launch.mjs"),
  );
  copyFile(
    join(REPOSITORY_ROOT, "packages/launcher/src/local-launch-security.mjs"),
    join(RUNTIME_ROOT, "local-launch-security.mjs"),
  );
  copyFile(
    join(REPOSITORY_ROOT, "packages/launcher/src/rollout-resolution.mjs"),
    join(RUNTIME_ROOT, "rollout-resolution.mjs"),
  );
  copyFile(
    join(REPOSITORY_ROOT, "packages/shared/package.json"),
    join(RUNTIME_ROOT, "node_modules/@codex-trajectory/shared/package.json"),
  );
  copyFile(
    join(REPOSITORY_ROOT, "packages/shared/src/launch-protocol.mjs"),
    join(RUNTIME_ROOT, "node_modules/@codex-trajectory/shared/src/launch-protocol.mjs"),
  );

  pruneOptionalImagePackages(SERVER_ROOT);
  scrubBuildPaths(SERVER_ROOT);
  writeMarketplace();
  copyFile(join(PACKAGED_PLUGIN_ROOT, "README.md"), join(MARKETPLACE_ROOT, "README.md"));
}

function auditArtifact() {
  const forbiddenNames = new Set([".env", ".env.local"]);
  for (const path of allPaths(MARKETPLACE_ROOT)) {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) {
      throw new Error(`The plugin artifact contains a symbolic link: ${path}`);
    }
    if (!stat.isFile()) continue;

    const extension = extname(path).toLowerCase();
    const filename = basename(path);
    if (extension === ".jsonl") {
      throw new Error(`The plugin artifact contains a rollout file: ${path}`);
    }
    if (extension === ".node") {
      throw new Error(`The plugin artifact contains a native Node binary: ${path}`);
    }
    if (extension === ".pem" || forbiddenNames.has(filename) || filename.startsWith(".env.")) {
      throw new Error(`The plugin artifact contains a private configuration file: ${path}`);
    }
    if (!TEXT_EXTENSIONS.has(extension)) continue;

    const contents = readFileSync(path, "utf8");
    if (contents.includes(REPOSITORY_ROOT)) {
      throw new Error(`The plugin artifact contains the build machine repository path: ${path}`);
    }
  }
}

async function handoffViewerUrl(handoffUrl) {
  const response = await fetch(handoffUrl, { cache: "no-store", redirect: "manual" });
  const location = response.headers.get("location");
  if (response.status !== 302 || !location) {
    throw new Error("The smoke-test handoff did not return its one-time redirect.");
  }
  return location;
}

async function stopChild(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise(resolvePromise => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
    }, 5_000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolvePromise();
    });
    child.kill("SIGTERM");
  });
}

async function smokeTest() {
  const launcherPath = join(RUNTIME_ROOT, "launch.mjs");
  const fixturePath = join(REPOSITORY_ROOT, "fixtures/sample-rollout.jsonl");
  const child = spawn(process.execPath, [launcherPath, fixturePath], {
    cwd: REPOSITORY_ROOT,
    env: process.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", chunk => {
    output = `${output}${chunk}`.slice(-65_536);
  });
  child.stderr.on("data", chunk => {
    output = `${output}${chunk}`.slice(-65_536);
  });

  try {
    const handoffUrl = await new Promise((resolvePromise, reject) => {
      const timer = setTimeout(() => reject(new Error("The packaged launcher smoke test timed out.")), 70_000);
      const inspectOutput = () => {
        const match = output.match(/^CODEX_TRAJECTORY_HANDOFF=(http:\/\/127[.]0[.]0[.]1:\d+\/\S+)$/m);
        if (!match) return;
        clearTimeout(timer);
        resolvePromise(match[1]);
      };
      child.stdout.on("data", inspectOutput);
      child.once("error", error => {
        clearTimeout(timer);
        reject(error);
      });
      child.once("exit", code => {
        clearTimeout(timer);
        reject(new Error(`The packaged launcher exited before readiness with code ${code ?? 1}.`));
      });
    });

    const viewerUrl = await handoffViewerUrl(handoffUrl);
    const response = await fetch(viewerUrl, { cache: "no-store", redirect: "error" });
    const page = await response.text();
    if (response.status !== 200 || !page.includes("Codex Trajectory")) {
      throw new Error("The packaged viewer did not return the expected page.");
    }
  } catch (error) {
    const details = output.trim();
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(details ? `${message}\n${details}` : message);
  } finally {
    await stopChild(child);
  }
}

async function main() {
  assertNoSharpUsage();
  await run(process.execPath, [join(REPOSITORY_ROOT, "packages/launcher/src/launch.mjs"), "build"]);
  assembleArtifact();
  auditArtifact();
  await smokeTest();
  console.log(`Packaged ${PLUGIN_NAME}@${MARKETPLACE_NAME} at ${MARKETPLACE_ROOT}`);
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
