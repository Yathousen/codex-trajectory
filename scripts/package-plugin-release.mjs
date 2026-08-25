import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

const SOURCE_SHA_PATTERN = /^[0-9a-f]{40}$/;
const RELEASE_TAG_PATTERN = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function gitHeadSha(repositoryRoot) {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: repositoryRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim().toLowerCase();
  } catch {
    return undefined;
  }
}

export function readReleaseProvenance({ repositoryRoot, sourcePluginRoot }) {
  const manifest = JSON.parse(
    readFileSync(join(sourcePluginRoot, ".codex-plugin/plugin.json"), "utf8"),
  );
  const configuredTag = process.env.CODEX_TRAJECTORY_SOURCE_TAG;
  const configuredSha = process.env.CODEX_TRAJECTORY_SOURCE_SHA?.toLowerCase();
  const checkedOutSha = gitHeadSha(repositoryRoot);

  if (configuredTag && !RELEASE_TAG_PATTERN.test(configuredTag)) {
    throw new Error("CODEX_TRAJECTORY_SOURCE_TAG must use the exact vX.Y.Z form.");
  }
  if (configuredTag && configuredTag !== `v${manifest.version}`) {
    throw new Error(
      `Source tag ${configuredTag} does not match plugin version ${manifest.version}.`,
    );
  }
  if (configuredSha && !SOURCE_SHA_PATTERN.test(configuredSha)) {
    throw new Error("CODEX_TRAJECTORY_SOURCE_SHA must be a 40-character Git commit SHA.");
  }
  if (configuredTag && !configuredSha) {
    throw new Error("Tagged packages must provide CODEX_TRAJECTORY_SOURCE_SHA.");
  }
  if (configuredSha && checkedOutSha && configuredSha !== checkedOutSha) {
    throw new Error(
      `Configured source SHA ${configuredSha} does not match checked-out SHA ${checkedOutSha}.`,
    );
  }

  const sourceSha = configuredSha ?? checkedOutSha;
  if (!sourceSha || !SOURCE_SHA_PATTERN.test(sourceSha)) {
    throw new Error(
      "A Git source SHA is required. Run from a Git checkout or set CODEX_TRAJECTORY_SOURCE_SHA.",
    );
  }
  return {
    manifest,
    sourceSha,
    sourceTag: configuredTag,
  };
}

export function writeMarketplaceReadme({ marketplaceRoot, manifest, provenance }) {
  const sourceTag = provenance.sourceTag
    ? `\`${provenance.sourceTag}\``
    : "not supplied (local build)";
  const pinnedRef = `release/v${manifest.version}`;
  const lines = [
    "# Codex Trajectory marketplace",
    "",
    "![Codex Trajectory banner](plugins/trajectory/assets/banner.png)",
    "",
    "This marketplace contains the Trajectory plugin and its prebuilt local Next.js runtime.",
    "The repository may be private, so Git authentication must grant access before installation or update.",
    "",
    "## Release provenance",
    "",
    `- Plugin version: \`${manifest.version}\``,
    `- Source tag: ${sourceTag}`,
    `- Source commit: \`${provenance.sourceSha}\``,
    "- Required runtime: Node.js 22.13 or newer",
    "",
    "## Install the latest channel",
    "",
    "```bash",
    "codex plugin marketplace add Yathousen/codex-trajectory --ref latest",
    "codex plugin add trajectory@codex-trajectory",
    "```",
    "",
    "## Install this pinned version",
    "",
    "```bash",
    `codex plugin marketplace add Yathousen/codex-trajectory --ref ${pinnedRef}`,
    "codex plugin add trajectory@codex-trajectory",
    "```",
    "",
    "## Update the latest channel",
    "",
    "```bash",
    "codex plugin marketplace upgrade codex-trajectory",
    "codex plugin add trajectory@codex-trajectory",
    "```",
    "",
    "## Switch to this pinned version",
    "",
    "```bash",
    "codex plugin marketplace remove codex-trajectory",
    `codex plugin marketplace add Yathousen/codex-trajectory --ref ${pinnedRef}`,
    "codex plugin add trajectory@codex-trajectory",
    "```",
    "",
    "Start a new Codex task after installing, updating, or switching channels.",
    "",
  ];
  writeFileSync(join(marketplaceRoot, "README.md"), lines.join("\n"));
}
