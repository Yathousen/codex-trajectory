# Contributing

## Set up the project

Install Node.js 22.13 or newer, then run:

```bash
npm ci
npm run demo
```

The demo uses the anonymized fixture in `fixtures/sample-rollout.jsonl`.

Keep code in the workspace that owns it: the Next.js UI and API live in `apps/web`, reusable rollout
logic lives in `packages/shared`, launcher behavior lives in `packages/launcher`, and Codex plugin
components live in `plugins/trajectory`.

## Before opening a pull request

Run each check and fix any failure:

```bash
npm run lint
npm run typecheck
npm test
npm run plugin:package
```

Keep the range reader incremental. Tests should not need a large real rollout file. Add synthetic
records or update the anonymized fixture instead.

## Prepare a release

Choose a stable semantic version and synchronize every committed version field:

```bash
npm run release:prepare -- X.Y.Z
```

The command only updates the root package, workspace manifests, lockfile, and plugin manifest. It
does not create a commit, tag, branch, release, or published artifact. Review and commit those files
to `main`, then create the matching source tag `vX.Y.Z` only after the commit is on `main`.

Pushing that tag validates the committed versions, requires the version to be newer than `latest`,
and packages the embedded runtime on Ubuntu, macOS, and Windows. The publishing job creates an
artifact-only commit, advances `latest`, and creates the immutable `release/vX.Y.Z` branch in one
atomic push. Do not move or reuse a published version branch; publish a higher patch version to
recover from a broken release.

## Protect rollout data

Do not commit real Codex rollout files, screenshots with private task data, absolute home-directory
paths, or copied tool output. The repository ignores JSONL files except for the sample fixture, but
contributors still need to review staged changes before committing.
