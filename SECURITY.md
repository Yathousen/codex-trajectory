# Security

## Local data model

Codex rollout files can contain prompts, model output, shell commands, tool results, file paths,
and secrets printed by tools. Treat every rollout as sensitive.

The application reads one explicitly configured local file. It does not upload rollout data. Both
local processes bind to `127.0.0.1`. Each launch generates separate browser and source
capabilities, a high-entropy subdomain of `.localhost`, and a fresh available UI port unless an
integrator explicitly configures one. The generated hostname keeps the browser origin unique even
with a fixed port, so a service worker or other persistent state from an earlier local service cannot
control the new launch. The browser capability arrives in a URL fragment, is removed immediately,
and stays in the authorized tab's origin-scoped `sessionStorage`. The browser sends it as an explicit
request header to an origin- and Host-checked Next.js route. No ambient authentication cookie is
used. The route adds the server-only capability required by the byte-range source. Project scripts
disable Next.js telemetry.

The launcher requires a separate per-launch nonce from a dedicated readiness endpoint before it
opens the browser. It writes the access URL to an owner-only temporary redirect file and gives the
desktop opener only that file's non-secret URL. The file is removed after handoff. Browser, source,
and readiness capabilities and the rollout path are removed from the opener environment.

Viewer executables and child working directories are anchored to the installed viewer directory,
not the directory from which the launcher is called. A relative rollout argument or environment
path is resolved against the caller's original working directory before trusted child processes
start. The desktop handoff also uses an absolute operating-system opener, the viewer working
directory, and a system-only executable search path. This keeps future skill or plugin launches
from executing task-workspace package scripts or opener binaries.

The source server returns the rollout filename and byte size to the browser. It does not return the
absolute filesystem path. It opens and verifies the selected regular file once and retains that
descriptor, so later path or symlink replacement cannot change the served file. Each byte-range
response is capped at 1 MiB, active range streams and connections are bounded, and slow sockets
have deadlines. Logical JSONL records are capped at 8 MiB before aggregation, decoding, parsing,
or detail fetching. Reverse pages retain at most 16 MiB, one reverse action scans at most 8 MiB,
one append poll consumes at most 4 MiB or 1,000 records, and the UI retains at most 10,000 event
summaries. Preview formatting and event classification have depth, breadth, string, scan, and
output budgets. Non-printing and bidirectional format controls in rollout-derived labels, previews,
keys, timestamps, and detail text are rendered as visible Unicode escapes.
An unterminated record already present at initial EOF stays available to the append reader, which
replaces its provisional event after the terminating newline arrives. Delayed reverse discovery
cannot overwrite append state that has already advanced.

The access link is a credential for the running viewer. The launcher hands it to the browser
through the private redirect without printing it to ordinary process output or placing it in
browser-opener arguments. Do not share it or expose either local port through a tunnel or reverse
proxy. Restarting the launcher rotates all launch capabilities and creates a new UI origin.

## Reporting a vulnerability

Use the repository's private vulnerability reporting feature when it is available. Otherwise,
open an issue that describes the behavior without attaching rollout files, prompts, credentials,
or other private task data.

Security fixes target the latest release and the `main` branch.
