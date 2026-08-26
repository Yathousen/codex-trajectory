# Trajectory plugin

![Codex Trajectory banner](assets/banner.png)

Open the current Codex task in a local rollout viewer. The plugin shows messages, reasoning, tool
calls, timing, token usage, and raw records.

## Install

Codex Trajectory requires Codex desktop with the in-app Browser enabled.

```bash
codex plugin marketplace add Yathousen/codex-trajectory --ref latest
codex plugin add trajectory@codex-trajectory
```

Start a new Codex task, then run `/trajectory` or invoke `$trajectory`.

The published plugin includes its production server. It does not install packages or build the app
when you invoke it.

## Update

```bash
codex plugin marketplace upgrade codex-trajectory
codex plugin add trajectory@codex-trajectory
```

Start a new task after updating.

## Develop locally

The [repository README](https://github.com/Yathousen/codex-trajectory#develop-from-source) covers
cloning the project, running the viewer, building the plugin marketplace, and installing the plugin
from a checkout.

Rollouts can contain private prompts, tool output, paths, and credentials. The viewer runs on
loopback and does not upload rollout data. Do not publish real rollout files.
