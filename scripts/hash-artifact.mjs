#!/usr/bin/env node

import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import process from "node:process";

function artifactFiles(root) {
  const files = [];
  const pending = [root];
  while (pending.length > 0) {
    const path = pending.pop();
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) {
      throw new Error(`Artifact hashing does not accept symbolic links: ${path}`);
    }
    if (stat.isFile()) {
      files.push(path);
      continue;
    }
    if (!stat.isDirectory()) continue;
    const entries = readdirSync(path)
      .sort((left, right) => right.localeCompare(left));
    for (const entry of entries) pending.push(resolve(path, entry));
  }
  return files.sort();
}

function hashArtifact(root) {
  const digest = createHash("sha256");
  for (const path of artifactFiles(root)) {
    const repositoryPath = relative(root, path).split(sep).join("/");
    const contents = readFileSync(path);
    const executable = (lstatSync(path).mode & 0o111) === 0 ? "-" : "x";
    digest.update(`${repositoryPath.length}:${repositoryPath}:${executable}:${contents.length}:`);
    digest.update(contents);
  }
  return digest.digest("hex");
}

try {
  if (process.argv.length !== 3) {
    throw new Error("Usage: node scripts/hash-artifact.mjs /path/to/artifact");
  }
  console.log(hashArtifact(resolve(process.cwd(), process.argv[2])));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
