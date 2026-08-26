---
name: trajectory
description: Open the current task's rollout in the embedded Trajectory viewer. Use when the user invokes /trajectory, $trajectory, or asks to inspect this task's rollout in Trajectory.
---

# Trajectory

Open the active task in the packaged local viewer.

## Choose the browser

Honor an explicit request for the in-app Browser or an external browser. Use the in-app Browser when the user does not specify one. Do not ask for a preference or silently switch to the other option if the selected browser is unavailable.

## Launch the viewer

1. Resolve `../../runtime/launch.mjs` relative to this `SKILL.md` and use its absolute path.
2. Start it with Node in a long-running terminal session with a PTY. Do not pass a rollout path, run npm, or rebuild the plugin.
3. Wait for one output line beginning with `CODEX_TRAJECTORY_HANDOFF=`. The value must be a loopback `http://127.0.0.1` URL. It expires after 60 seconds and works once. Keep the terminal session identifier so the server can be stopped if setup fails.
4. Treat any launcher exit, timeout, or missing handoff line as a failure. Report the launcher error without looking for a different rollout.

## Open it in the in-app Browser

1. Read and follow `$browser:control-in-app-browser` before any browser action.
2. Select exactly the in-app Browser connection named `iab`. Do not use Chrome, another browser connection, web search, or an operating-system opener.
3. Create a new tab, reveal the Browser, and navigate the tab to the one-time handoff URL.
4. Verify that the Trajectory page rendered. Do not inspect, copy, or print the tab URL after the redirect because it contains a private launch capability.
5. Mark the tab deliverable so it remains open after this turn. Leave the launcher terminal session running on success.

## Open it in an external browser

1. Use the operating system's URL opener, or the user's named external browser when available, to open the one-time handoff URL exactly once.
2. Do not use the in-app Browser, print the redirected URL, or inspect the authenticated destination.
3. Treat a successful opener process as delivery and leave the launcher terminal session running.

If launch or delivery fails in the selected browser, interrupt the launcher terminal session before reporting the error. The user can then request the other browser option.
