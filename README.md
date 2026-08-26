![Codex Trajectory banner](plugins/trajectory/assets/banner.png)

![Codex Trajectory displaying a five-turn sample rollout with reasoning, tool calls, token usage, and record details](docs/codex-trajectory.png)

# Codex Trajectory

[![Build](https://github.com/Yathousen/codex-trajectory/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Yathousen/codex-trajectory/actions/workflows/ci.yml)
[![Release](https://github.com/Yathousen/codex-trajectory/actions/workflows/release-plugin.yml/badge.svg)](https://github.com/Yathousen/codex-trajectory/actions/workflows/release-plugin.yml)
[![Latest release](https://img.shields.io/github/v/release/Yathousen/codex-trajectory?sort=semver)](https://github.com/Yathousen/codex-trajectory/releases/latest)
[![License: MIT](https://img.shields.io/github/license/Yathousen/codex-trajectory)](LICENSE)
[![Node.js 22.13+](https://img.shields.io/badge/node-%3E%3D22.13-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org/)

A local viewer for Codex rollout files. It shows messages, reasoning, tool calls, timing, token
usage, and raw records without loading the entire JSONL file into browser memory.

## Install the plugin

Codex Trajectory requires Codex desktop with the in-app Browser enabled.

```bash
codex plugin marketplace add Yathousen/codex-trajectory --ref latest
codex plugin add trajectory@codex-trajectory
```

Start a new Codex task, then run `/trajectory` or invoke `$trajectory`. The plugin opens the
current task in the local viewer.

To update it later:

```bash
codex plugin marketplace upgrade codex-trajectory
codex plugin add trajectory@codex-trajectory
```

Start a new task after updating so Codex loads the new plugin version.

## Develop from source

Requirements:

- Node.js 22.13 or newer
- npm
- Codex desktop, only if you want to install the plugin locally

Clone the repository and install its dependencies:

```bash
git clone https://github.com/Yathousen/codex-trajectory.git
cd codex-trajectory
npm ci
```

### Run the viewer

Open the included anonymized demo:

```bash
npm run demo
```

Or open a rollout file:

```bash
npm run dev -- "/absolute/path/to/rollout.jsonl"
```

Codex usually stores local rollouts under `~/.codex/sessions/YYYY/MM/DD/` on macOS and Linux,
or `%USERPROFILE%\.codex\sessions\` on Windows. This location can change between Codex versions.

### Build the viewer

```bash
npm run build
npm start -- "/absolute/path/to/rollout.jsonl"
```

### Build or install the plugin

Build the plugin marketplace into `dist/plugin-marketplace/`:

```bash
npm run plugin:package
```

Build and install the plugin from this checkout:

```bash
npm run plugin:install
```

Rerun `npm run plugin:install` after local changes. Start a new Codex task before testing the
updated plugin.

### Run the checks

```bash
npm run lint
npm run typecheck
npm test
```

## Repository layout

| Path | Contents |
| --- | --- |
| `apps/web` | Next.js viewer and local API routes |
| `packages/shared` | Rollout parsing and shared types |
| `packages/launcher` | Local server and browser launcher |
| `plugins/trajectory` | Codex plugin source |
| `scripts` | Plugin packaging and release scripts |
| `fixtures` | Anonymized sample rollout |

## Privacy

Rollouts can contain prompts, model output, commands, local paths, and credentials printed by
tools. Do not publish real rollout files. The viewer runs on loopback and does not upload rollout
data. See [SECURITY.md](SECURITY.md) for the full local-data and vulnerability-reporting policy.

## License

Codex Trajectory is available under the [MIT License](LICENSE). The interface was adapted from
DeepSeek Harness's trajectory package. See [ATTRIBUTION.md](ATTRIBUTION.md) for details.
