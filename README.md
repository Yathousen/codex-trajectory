# Codex Trajectory marketplace

![Codex Trajectory banner](plugins/trajectory/assets/banner.png)

This marketplace contains the Trajectory plugin and its prebuilt local Next.js runtime.
It is published from the public `Yathousen/codex-trajectory` Git repository.

## Release provenance

- Plugin version: `0.1.0`
- Source tag: `v0.1.0`
- Source commit: `926534261050c6a322709e402fdb3219af0ddf40`
- Required runtime: Node.js 22.13 or newer

## Install the latest channel

```bash
codex plugin marketplace add Yathousen/codex-trajectory --ref latest
codex plugin add trajectory@codex-trajectory
```

## Install this pinned version

```bash
codex plugin marketplace add Yathousen/codex-trajectory --ref release/v0.1.0
codex plugin add trajectory@codex-trajectory
```

## Update the latest channel

```bash
codex plugin marketplace upgrade codex-trajectory
codex plugin add trajectory@codex-trajectory
```

## Switch to this pinned version

```bash
codex plugin marketplace remove codex-trajectory
codex plugin marketplace add Yathousen/codex-trajectory --ref release/v0.1.0
codex plugin add trajectory@codex-trajectory
```

Start a new Codex task after installing, updating, or switching channels.
