# Contributing

## Set up the project

Install Node.js 22.13 or newer, then run:

```bash
npm ci
npm run demo
```

The demo uses the anonymized fixture in `fixtures/sample-rollout.jsonl`.

## Before opening a pull request

Run each check and fix any failure:

```bash
npm run lint
npm run typecheck
npm test
npm run build
```

Keep the range reader incremental. Tests should not need a large real rollout file. Add synthetic
records or update the anonymized fixture instead.

## Protect rollout data

Do not commit real Codex rollout files, screenshots with private task data, absolute home-directory
paths, or copied tool output. The repository ignores JSONL files except for the sample fixture, but
contributors still need to review staged changes before committing.
