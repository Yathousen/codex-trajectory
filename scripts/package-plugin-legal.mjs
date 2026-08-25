import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative } from "node:path";

const LICENSE_FILENAME_PATTERN = /^(?:licen[cs]e|copying|notice)(?:[._-].*)?$/i;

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
    if (!lstatSync(current).isDirectory()) continue;
    for (const entry of readdirSync(current)) pending.push(join(current, entry));
  }
  return paths;
}

export function runtimePackageDirectories(serverRoot) {
  const nodeModulesRoot = join(serverRoot, "node_modules");
  const directories = [];
  const entries = readdirSync(nodeModulesRoot, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .sort((left, right) => left.name.localeCompare(right.name));
  for (const entry of entries) {
    const packageRoot = join(nodeModulesRoot, entry.name);
    if (!entry.name.startsWith("@")) {
      if (existsSync(join(packageRoot, "package.json"))) directories.push(packageRoot);
      continue;
    }

    const scopedEntries = readdirSync(packageRoot, { withFileTypes: true })
      .filter(scopedEntry => scopedEntry.isDirectory())
      .sort((left, right) => left.name.localeCompare(right.name));
    for (const scopedEntry of scopedEntries) {
      const scopedPackageRoot = join(packageRoot, scopedEntry.name);
      if (existsSync(join(scopedPackageRoot, "package.json"))) {
        directories.push(scopedPackageRoot);
      }
    }
  }
  return directories;
}

function licenseSourceForPackage(repositoryRoot, manifest) {
  const overrides = new Map([
    ["@next/env", join(repositoryRoot, "node_modules/next/license.md")],
    ["client-only", join(repositoryRoot, "node_modules/react/LICENSE")],
  ]);
  const override = overrides.get(manifest.name);
  if (override) return override;

  const sourceRoot = join(repositoryRoot, "node_modules", ...manifest.name.split("/"));
  if (!existsSync(sourceRoot)) {
    throw new Error(`Unable to find the source package for ${manifest.name}.`);
  }
  const candidates = readdirSync(sourceRoot, { withFileTypes: true })
    .filter(entry => entry.isFile() && LICENSE_FILENAME_PATTERN.test(entry.name))
    .map(entry => entry.name)
    .sort((left, right) => left.localeCompare(right));
  if (candidates.length === 0) {
    throw new Error(`Dependency ${manifest.name} does not include a license file.`);
  }
  return join(sourceRoot, candidates[0]);
}

function packageLicenseLabel(license) {
  if (typeof license === "string") return license;
  if (license && typeof license === "object") return JSON.stringify(license);
  return "Not declared";
}

function markdownCell(value) {
  return String(value).replaceAll("|", "\\|").replaceAll("\n", " ");
}

function copyNextCompiledLicenses(repositoryRoot, thirdPartyLicensesRoot) {
  const sourceRoot = join(repositoryRoot, "node_modules/next/dist/compiled");
  const destinationRoot = join(thirdPartyLicensesRoot, "next-compiled");
  let copied = 0;
  for (const path of allPaths(sourceRoot)) {
    const stat = lstatSync(path);
    if (!stat.isFile() || !LICENSE_FILENAME_PATTERN.test(basename(path))) continue;
    copyFile(path, join(destinationRoot, relative(sourceRoot, path)));
    copied += 1;
  }
  if (copied === 0) {
    throw new Error("Next.js did not provide its compiled dependency license files.");
  }
  return copied;
}

function compiledRuntimePackages(serverRoot) {
  const compiledRoot = join(serverRoot, "node_modules/next/dist/compiled");
  if (!existsSync(compiledRoot)) return [];
  const packages = new Map();
  for (const path of allPaths(compiledRoot)) {
    if (basename(path) !== "package.json" || !lstatSync(path).isFile()) continue;
    const manifest = JSON.parse(readFileSync(path, "utf8"));
    if (typeof manifest.name !== "string" || typeof manifest.version !== "string") continue;
    const key = `${manifest.name}@${manifest.version}`;
    if (!packages.has(key)) {
      packages.set(key, {
        name: manifest.name,
        version: manifest.version,
        license: packageLicenseLabel(manifest.license),
      });
    }
  }
  return [...packages.values()].sort((left, right) => (
    left.name.localeCompare(right.name) || left.version.localeCompare(right.version)
  ));
}

export function writeLegalNotices({ repositoryRoot, packagedPluginRoot, serverRoot }) {
  const thirdPartyLicensesRoot = join(packagedPluginRoot, "third-party-licenses");
  copyFile(join(repositoryRoot, "LICENSE"), join(packagedPluginRoot, "LICENSE"));
  copyFile(
    join(repositoryRoot, "ATTRIBUTION.md"),
    join(packagedPluginRoot, "ATTRIBUTION.md"),
  );

  const directPackages = runtimePackageDirectories(serverRoot)
    .map(packageRoot => JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8")))
    .sort((left, right) => left.name.localeCompare(right.name));
  const directNotices = directPackages.map(manifest => {
    if (typeof manifest.name !== "string" || typeof manifest.version !== "string") {
      throw new Error("A packaged runtime dependency has invalid package metadata.");
    }
    const filename = `${manifest.name.replace(/^@/, "").replaceAll("/", "-")}-${manifest.version}-LICENSE.txt`;
    copyFile(
      licenseSourceForPackage(repositoryRoot, manifest),
      join(thirdPartyLicensesRoot, filename),
    );
    return {
      name: manifest.name,
      version: manifest.version,
      license: packageLicenseLabel(manifest.license),
      licensePath: `third-party-licenses/${filename}`,
    };
  });

  const compiledLicenseCount = copyNextCompiledLicenses(
    repositoryRoot,
    thirdPartyLicensesRoot,
  );
  const bundledPackages = compiledRuntimePackages(serverRoot);
  const lines = [
    "# Third-party notices",
    "",
    "This inventory is generated from the package manifests embedded in the Trajectory runtime.",
    "The corresponding license texts are included with this plugin.",
    "",
    "## Runtime packages",
    "",
    "| Package | Version | Declared license | Included license |",
    "| --- | --- | --- | --- |",
    ...directNotices.map(notice => (
      `| ${markdownCell(notice.name)} | ${markdownCell(notice.version)} | ${markdownCell(notice.license)} | \`${notice.licensePath}\` |`
    )),
    "",
    "## Software compiled into Next.js",
    "",
    `Next.js supplied ${compiledLicenseCount} compiled-dependency license files. They are preserved under \`third-party-licenses/next-compiled/\`.`,
    "",
    "| Package | Version | Declared license |",
    "| --- | --- | --- |",
    ...bundledPackages.map(manifest => (
      `| ${markdownCell(manifest.name)} | ${markdownCell(manifest.version)} | ${markdownCell(manifest.license)} |`
    )),
    "",
  ];
  writeFileSync(
    join(packagedPluginRoot, "THIRD_PARTY_NOTICES.md"),
    lines.join("\n"),
  );
}
