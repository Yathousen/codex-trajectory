# Trajectory plugin

![Codex Trajectory banner](assets/banner.png)

The `/trajectory` skill opens the current task in the local Trajectory viewer. The plugin
contains a production Next.js server, so invocation does not install dependencies or build the app.

## Build the local marketplace

Run this command from the repository root:

```bash
npm run plugin:package
```

The command writes the complete ignored marketplace to `dist/plugin-marketplace/`. It builds the
standalone web server, audits the packaged files, and runs a smoke test with the anonymized fixture.

## Install locally

From the repository root:

```bash
npm run plugin:install
```

This packages the plugin, applies a cachebuster to the generated copy, configures the local
marketplace when needed, and installs `trajectory@codex-trajectory`.

Start a new task after installation, then run `/trajectory` or invoke `$trajectory`.

The skill starts the embedded server in a long-running terminal session and opens a one-time
loopback handoff in the in-app Browser by default. The user can request an external browser instead.
Stop the launcher process with Ctrl-C when the viewer is no longer needed.

## Reinstall after a local change

Run the same command after a local change:

```bash
npm run plugin:install
```

The source manifest stays at `0.1.0`. The install command adds a single cachebuster only to the
generated plugin, then reinstalls it. Use a new task so the app loads the updated skill and runtime.

## Requirements

- Codex desktop with the in-app Browser enabled
- Node.js 22.13 or newer
- A local Codex task with a discoverable rollout under `CODEX_HOME/sessions` or `~/.codex/sessions`

Rollouts can contain prompts, tool output, local paths, and credentials. The server binds to
loopback. The plugin exchanges its authenticated viewer URL through a single-use handoff that
expires after 60 seconds.
