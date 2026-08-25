#!/usr/bin/env node

import {
  existsSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const REPOSITORY_ROOT = resolve(fileURLToPath(new URL("../", import.meta.url)));
const ROOT_MANIFEST_PATH = join(REPOSITORY_ROOT, "package.json");
const LOCKFILE_PATH = join(REPOSITORY_ROOT, "package-lock.json");
const PLUGIN_MANIFEST_PATH = join(
  REPOSITORY_ROOT,
  "plugins/trajectory/.codex-plugin/plugin.json",
);
const STABLE_VERSION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const RELEASE_TAG_PATTERN = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function displayPath(path) {
  const repositoryPath = relative(REPOSITORY_ROOT, path);
  return repositoryPath || ".";
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Unable to read ${displayPath(path)}: ${message}`);
  }
}

function writeJsonIfChanged(path, value) {
  const contents = `${JSON.stringify(value, null, 2)}\n`;
  if (readFileSync(path, "utf8") === contents) return false;
  writeFileSync(path, contents);
  return true;
}

function requireStableVersion(version, label = "Version") {
  if (typeof version !== "string" || !STABLE_VERSION_PATTERN.test(version)) {
    throw new Error(`${label} must be a stable semantic version in X.Y.Z form.`);
  }
  return version;
}

function versionFromTag(tag) {
  if (typeof tag !== "string" || !RELEASE_TAG_PATTERN.test(tag)) {
    throw new Error("Release tags must use the exact vX.Y.Z form.");
  }
  return tag.slice(1);
}

function workspaceManifestPaths(rootManifest) {
  if (!Array.isArray(rootManifest.workspaces)) {
    throw new Error("package.json must declare workspaces as an array.");
  }

  const paths = [];
  for (const workspace of rootManifest.workspaces) {
    if (typeof workspace !== "string") {
      throw new Error("Every workspace declaration must be a string path.");
    }

    if (!workspace.includes("*")) {
      const manifestPath = join(REPOSITORY_ROOT, workspace, "package.json");
      if (!existsSync(manifestPath)) {
        throw new Error(`Workspace manifest is missing: ${displayPath(manifestPath)}`);
      }
      paths.push(manifestPath);
      continue;
    }

    if (!workspace.endsWith("/*") || workspace.slice(0, -2).includes("*")) {
      throw new Error(`Unsupported workspace pattern: ${workspace}`);
    }

    const workspaceRoot = join(REPOSITORY_ROOT, workspace.slice(0, -2));
    if (!existsSync(workspaceRoot)) {
      throw new Error(`Workspace directory is missing: ${displayPath(workspaceRoot)}`);
    }
    const entries = readdirSync(workspaceRoot, { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      const manifestPath = join(workspaceRoot, entry.name, "package.json");
      if (existsSync(manifestPath)) paths.push(manifestPath);
    }
  }

  return [...new Set(paths)].sort();
}

function lockfileKeyForManifest(manifestPath) {
  return relative(REPOSITORY_ROOT, dirname(manifestPath)).split(sep).join("/");
}

function readReleaseFiles() {
  const rootManifest = readJson(ROOT_MANIFEST_PATH);
  const workspacePaths = workspaceManifestPaths(rootManifest);
  const workspaces = workspacePaths.map(path => ({ path, manifest: readJson(path) }));
  const pluginManifest = readJson(PLUGIN_MANIFEST_PATH);
  const lockfile = readJson(LOCKFILE_PATH);
  if (!lockfile.packages || typeof lockfile.packages !== "object") {
    throw new Error("package-lock.json must contain a packages object.");
  }

  return {
    rootManifest,
    workspaces,
    pluginManifest,
    lockfile,
  };
}

function versionLocations(files) {
  const locations = [
    { label: "package.json", value: files.rootManifest.version },
    {
      label: "plugins/trajectory/.codex-plugin/plugin.json",
      value: files.pluginManifest.version,
    },
    { label: "package-lock.json", value: files.lockfile.version },
    {
      label: 'package-lock.json packages[""]',
      value: files.lockfile.packages[""]?.version,
    },
  ];

  for (const workspace of files.workspaces) {
    const key = lockfileKeyForManifest(workspace.path);
    locations.push(
      { label: displayPath(workspace.path), value: workspace.manifest.version },
      {
        label: `package-lock.json packages["${key}"]`,
        value: files.lockfile.packages[key]?.version,
      },
    );
  }
  return locations;
}

function assertVersionsMatch(expectedVersion) {
  requireStableVersion(expectedVersion);
  const mismatches = versionLocations(readReleaseFiles())
    .filter(location => location.value !== expectedVersion);
  if (mismatches.length === 0) return;

  const details = mismatches
    .map(location => `- ${location.label}: ${JSON.stringify(location.value)}`)
    .join("\n");
  throw new Error(`Committed versions must all equal ${expectedVersion}:\n${details}`);
}

function prepareVersion(version) {
  requireStableVersion(version);
  const files = readReleaseFiles();

  files.rootManifest.version = version;
  files.pluginManifest.version = version;
  files.lockfile.version = version;
  if (!files.lockfile.packages[""]) {
    throw new Error('package-lock.json is missing packages[""].');
  }
  files.lockfile.packages[""].version = version;

  for (const workspace of files.workspaces) {
    const key = lockfileKeyForManifest(workspace.path);
    if (!files.lockfile.packages[key]) {
      throw new Error(`package-lock.json is missing packages["${key}"].`);
    }
    workspace.manifest.version = version;
    files.lockfile.packages[key].version = version;
  }

  const changedPaths = [];
  if (writeJsonIfChanged(ROOT_MANIFEST_PATH, files.rootManifest)) {
    changedPaths.push(displayPath(ROOT_MANIFEST_PATH));
  }
  for (const workspace of files.workspaces) {
    if (writeJsonIfChanged(workspace.path, workspace.manifest)) {
      changedPaths.push(displayPath(workspace.path));
    }
  }
  if (writeJsonIfChanged(PLUGIN_MANIFEST_PATH, files.pluginManifest)) {
    changedPaths.push(displayPath(PLUGIN_MANIFEST_PATH));
  }
  if (writeJsonIfChanged(LOCKFILE_PATH, files.lockfile)) {
    changedPaths.push(displayPath(LOCKFILE_PATH));
  }

  assertVersionsMatch(version);
  if (changedPaths.length === 0) {
    console.log(`Release version ${version} is already prepared.`);
    return;
  }
  console.log(`Prepared release version ${version}: ${changedPaths.join(", ")}`);
}

function parsedVersion(version, label) {
  requireStableVersion(version, label);
  return version.split(".").map(component => BigInt(component));
}

function compareVersions(leftVersion, rightVersion) {
  const left = parsedVersion(leftVersion, "Candidate version");
  const right = parsedVersion(rightVersion, "Published version");
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] > right[index]) return 1;
    if (left[index] < right[index]) return -1;
  }
  return 0;
}

function assertNewer(candidateVersion, publishedManifestPath) {
  requireStableVersion(candidateVersion, "Candidate version");
  const manifestPath = resolve(process.cwd(), publishedManifestPath);
  const publishedManifest = readJson(manifestPath);
  const publishedVersion = requireStableVersion(
    publishedManifest.version,
    "Published plugin version",
  );
  if (compareVersions(candidateVersion, publishedVersion) <= 0) {
    throw new Error(
      `Release ${candidateVersion} must be newer than the latest published version ${publishedVersion}.`,
    );
  }
  console.log(`${candidateVersion} is newer than ${publishedVersion}.`);
}

function printUsage() {
  console.error("Usage: node scripts/release-version.mjs prepare X.Y.Z");
  console.error("       node scripts/release-version.mjs check-tag vX.Y.Z");
  console.error(
    "       node scripts/release-version.mjs assert-newer X.Y.Z /path/to/plugin.json",
  );
}

function main() {
  const [command, ...args] = process.argv.slice(2);
  if (command === "prepare" && args.length === 1) {
    prepareVersion(args[0]);
    return;
  }
  if (command === "check-tag" && args.length === 1) {
    const version = versionFromTag(args[0]);
    assertVersionsMatch(version);
    console.log(version);
    return;
  }
  if (command === "assert-newer" && args.length === 2) {
    assertNewer(args[0], args[1]);
    return;
  }
  printUsage();
  process.exitCode = 1;
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
