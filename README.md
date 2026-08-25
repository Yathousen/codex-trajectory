# Codex Trajectory

![Codex Trajectory banner](plugins/trajectory/assets/banner.png)

A local web viewer for Codex rollout JSONL files. It opens at the newest records, loads older
history as you scroll, and reads the file in byte ranges instead of putting the full rollout in
browser memory.

![Codex Trajectory displaying a five-turn sample rollout with reasoning, tool calls, token usage, and record details](docs/codex-trajectory.png)

This repository is an npm monorepo. It keeps the local web application, reusable trajectory code,
launcher, and Codex plugin package separate. The plugin builds a self-contained local marketplace;
its `/trajectory` skill opens the active Codex task in the in-app Browser.

## Repository layout

| Path | Responsibility |
| --- | --- |
| `apps/web` | Next.js frontend and loopback-only API routes |
| `packages/shared` | Codex record types, classification, range reading, display helpers, and launch protocol |
| `packages/launcher` | CLI argument handling, Next.js process lifecycle, and one-time browser handoff |
| `plugins/trajectory` | Plugin manifest, `/trajectory` skill, and local package documentation |
| `scripts` | Version preparation, plugin packaging, artifact checks, and bundled-server smoke testing |
| `fixtures` | Anonymized rollout data used by the demo and tests |

## What it shows

- User input, assistant messages, reasoning summaries, context records, tool calls, and tool output
- A trajectory overview that updates as older records load
- Turn and model-step grouping
- Tool-call timing and linked output
- Incremental uncached input and output usage, with top-bar totals for uncached input, output, and current cache
- Search, turn folding, reasoning folding, and a full-record inspector
- Newly appended JSONL records without a browser refresh

## Requirements

- Node.js 22.13 or newer
- npm
- A local Codex rollout JSONL file, or the included anonymized fixture

## Try the anonymized demo

```bash
npm install
npm run demo
```

The launcher waits for the app and opens an authorized tab in the default browser. A 60-second,
single-use loopback handoff redirects the browser to the authorized URL. The session-long browser
capability travels in the final URL fragment, is removed from the address bar immediately, and
stays in that tab's port-scoped session storage. It is never printed to ordinary process output or
passed in browser-opener process arguments. On macOS and Linux, opener arguments may contain the
short-lived handoff URL instead. Windows receives that handoff URL over standard input.

The launcher asks the operating system for an available loopback port, then starts the installed
Next.js CLI directly. There is no separate source server or intermediate Next.js wrapper process.

## Open a Codex rollout

Pass one absolute or repository-relative path after `--`:

```bash
npm run dev -- "/absolute/path/to/rollout.jsonl"
```

Codex installations commonly keep local rollouts under
`~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` on macOS and Linux, or the corresponding
`%USERPROFILE%\.codex\sessions` directory on Windows. This location and the JSONL schema are
Codex implementation details and may change.

To locate recent files on macOS or Linux:

```bash
find "$HOME/.codex/sessions" -type f -name 'rollout-*.jsonl' | sort | tail -20
```

PowerShell equivalent:

```powershell
Get-ChildItem "$HOME\.codex\sessions" -Recurse -Filter 'rollout-*.jsonl' |
  Sort-Object LastWriteTime |
  Select-Object -Last 20
```

`CODEX_ROLLOUT_PATH` is also supported when another local tool launches the viewer:

```bash
CODEX_ROLLOUT_PATH="/absolute/path/to/rollout.jsonl" npm run dev
```

In PowerShell:

```powershell
$env:CODEX_ROLLOUT_PATH = "C:\path\to\rollout.jsonl"
npm run dev
```

## Open the current Codex task with `/trajectory`

Package and install `trajectory@codex-trajectory` from the repository root:

```bash
npm run plugin:install
```

The command rebuilds the marketplace, adds a local cachebuster, configures the marketplace when
needed, and installs the plugin. Start a new task, then run `/trajectory` or `$trajectory`. The skill
opens the viewer in the in-app Browser by default. Ask for an external browser to use the system
browser instead. The server remains attached to its launcher terminal until that process receives
Ctrl-C.

`dist/plugin-marketplace/` is ignored. It has the same marketplace and plugin directory layout that
the release workflow publishes to the distribution branches.

## Install a private Git release

The repository stays private. Configure Git credentials that can read
`Yathousen/codex-trajectory`, then install the moving `latest` channel:

```bash
codex plugin marketplace add Yathousen/codex-trajectory --ref latest
codex plugin add trajectory@codex-trajectory
```

To pin an immutable release, select its `release/vX.Y.Z` branch:

```bash
codex plugin marketplace add Yathousen/codex-trajectory --ref release/v0.1.0
codex plugin add trajectory@codex-trajectory
```

Refresh the latest channel and reinstall the plugin:

```bash
codex plugin marketplace upgrade codex-trajectory
codex plugin add trajectory@codex-trajectory
```

To switch channels, remove the configured marketplace before adding the other ref:

```bash
codex plugin marketplace remove codex-trajectory
codex plugin marketplace add Yathousen/codex-trajectory --ref release/v0.1.0
codex plugin add trajectory@codex-trajectory
```

Start a new Codex task after an installation, update, or channel switch.

## Release distribution

| Purpose | Git ref |
| --- | --- |
| Source snapshot and workflow trigger | Tag `vX.Y.Z` |
| Moving install channel | Branch `latest` |
| Immutable install channel | Branch `release/vX.Y.Z` |

Prepare a stable version before tagging it:

```bash
npm run release:prepare -- X.Y.Z
```

The command synchronizes the root package, workspace manifests, lockfile, and plugin manifest. It
does not commit, tag, or publish. After the prepared files are committed to `main`, pushing the
matching `vX.Y.Z` tag runs source checks and packaged-runtime smoke tests on Ubuntu, macOS, and
Windows. The workflow then creates one artifact-only commit and atomically advances `latest` while
creating `release/vX.Y.Z` at the same commit. Existing version branches and non-increasing versions
are rejected; recovery uses a higher patch version.

## Production mode

Build the app once:

```bash
npm run build
```

Then start it with a rollout path:

```bash
npm start -- "/absolute/path/to/rollout.jsonl"
```

One production build can serve many concurrent `npm start` launches. Each launch gets its own
operating-system-selected port, hostname, browser capability, readiness nonce, and Next.js process.
Next.js permits only one hot-reload development server per checkout, so use production mode when a
tool needs concurrent viewers.

## Configuration

| Setting | Default | Purpose |
| --- | --- | --- |
| CLI path argument | None | Rollout JSONL file to read |
| `CODEX_ROLLOUT_PATH` | None | Fallback when no CLI path is supplied |
| `CODEX_SESSION_ID` | Current Codex task | Task identifier used when no rollout path is supplied |
| `CODEX_THREAD_ID` | Current Codex task | Fallback task identifier when `CODEX_SESSION_ID` is absent |
| `CODEX_HOME` | `~/.codex` | Codex root containing the sessions directory |
| `CODEX_TRAJECTORY_UI_PORT` | Random available port | Optional fixed local Next.js port for integrations |
| `CODEX_TRAJECTORY_BROWSER_TOKEN` | Random per launch | Optional 32–256 character browser capability for integrators |

The CLI argument takes precedence over `CODEX_ROLLOUT_PATH`. The launcher generates the browser
capability automatically; ordinary local use should not set it. It also uses a separate per-launch
readiness nonce internally. Every launch uses a new high-entropy subdomain of
`.localhost`, so its browser origin stays fresh even when an integration configures a fixed port.

## Privacy and security

Rollouts may contain prompts, model output, shell commands, tool results, local file paths, and
credentials printed by tools. Do not publish a real rollout or use one as a test fixture.

The viewer does not upload rollout data. Its Next.js process binds to `127.0.0.1`. The UI opens through
a high-entropy per-launch `.localhost` hostname, preventing persistent browser state from a prior
local service from sharing its origin. A per-launch browser capability stays in the authorized tab's
`sessionStorage`, scoped to that exact hostname and port. The browser sends it explicitly to an
origin-checked Next.js route; no ambient cookie is used. The route reads the configured file
directly. The browser never receives the absolute rollout path. Before opening the browser, the
launcher verifies a launch-specific readiness response. It then creates a 60-second, single-use
loopback handoff that redirects once with caching and referrer forwarding disabled. On macOS and
Linux, desktop-opener arguments may contain this short-lived handoff URL. The session-long browser
capability remains absent from opener arguments and ordinary launcher logs.
The launcher selects its desktop opener from an absolute system path, gives it the viewer directory
as its working directory, and replaces caller-supplied executable search paths with system-only
paths.

The Next.js backend opens and verifies the selected regular file once, then serves all metadata and
ranges from that pinned file descriptor. Appends to that file remain visible, while replacing its
directory entry does not switch the viewer to a different file. Each range request is limited to
1 MiB, no more than eight range streams run at once, and one logical JSONL record is limited to
8 MiB before decoding or rendering. Reverse pages, newline scans, append polls, and retained browser
events have separate aggregate limits.

Rollout-derived control and bidirectional formatting characters are displayed as visible Unicode
escapes. This keeps deceptive filenames, commands, object keys, and tool output from changing their
apparent direction or hiding terminal-style controls in the viewer.

The `.gitignore` blocks JSONL files except for `fixtures/sample-rollout.jsonl`. Review staged files
before every commit because screenshots and other formats can still contain private data.

See [SECURITY.md](SECURITY.md) for vulnerability reporting and the local-data model.

## How large files are handled

- The first read starts at the end of the file.
- Older history is prepended in 384 KiB chunks as the top of the ledger approaches the viewport.
- The ledger virtualizes rendered rows.
- Selecting a record fetches only that record and its linked tool output.
- A reverse page retains at most 80 records or 16 MiB and scans at most 8 MiB per action.
- The viewer polls file metadata every two seconds and reads at most 4 MiB or 1,000 appended records per poll.
- The browser keeps a moving window of at most 10,000 classified event summaries.
- An initial partial EOF record is replaced in place when its remaining bytes and newline arrive.
- Oversized logical records become bounded parse-error rows; the reader resumes at the next newline.

An 80 MiB rollout remains an 80 MiB file on disk. The browser holds only the current bounded event
window, not the entire source file. Searching applies to that window only.

## Development

```bash
npm run lint
npm run typecheck
npm test
npm run plugin:package
```

Run these commands from the repository root. npm installs one lockfile for every workspace.

Tests use temporary synthetic rollouts and the anonymized fixture. CI runs the same checks plus a
production dependency audit. Dependabot checks npm packages weekly and GitHub Actions monthly.

## Current limitations

- The viewer follows the current Codex rollout schema, which is not a documented stable public API.
- It reads one rollout at a time.
- Search covers the current bounded event window.
- The viewer keeps the originally opened file identity. Restart it after file rotation or path replacement.

## Author

[Yathousen](https://github.com/Yathousen)

## Attribution and license

The UI structure and styling were adapted from DeepSeek Harness's trajectory package. The runtime,
JSONL range reader, Codex adapter, and Next.js range backend are implemented in this repository. See
[ATTRIBUTION.md](ATTRIBUTION.md) for the upstream notice and license text.

This project is available under the [MIT License](LICENSE).
