# CLI reference

`--wake-root <path>` selects a Wake home and defaults to the current directory.
After `wake sandbox build` creates `<wake-root>/docker/Dockerfile`, runtime
commands automatically execute in the sandbox; pass `--no-sandbox` to run them
on the host. See [Getting started](getting-started.md) for an operational
walkthrough and [Configuration](configuration.md) for Wake-home settings.

## Commands

| Command | Purpose |
| --- | --- |
| `wake init <path>` | Scaffolds an empty Wake home with configuration, prompts, setup guide, workspace directory, Dockerfiles, and empty durable-state directories. To use a source checkout, set `host.development.mode: source` and `host.development.repoRoot` in `config.yaml` after initialization. |
| `wake tick` | Runs one bounded control-plane advancement pass. |
| `wake start` | Runs the resident advancement loop. |
| `wake stop` | Waits for active runs to finish before stopping the resident flow. |
| `wake ui` | Starts the web UI surface; its API host and port come from `surfaces.api`. |
| `wake api` | Starts the target API surface. |
| `wake smoke` | Starts a smoke invocation using the configured default runner pool. |
| `wake doctor` | Diagnoses configuration, provider, Docker, and sandbox setup. It runs on the host. |
| `wake validate-state` | Validates control-plane state health under `.wake/`. |
| `wake audit` | Shows durable autonomous-decision audit history. |
| `wake correlate` | Manually correlates a resource with a WorkItem through the public control-plane surface. |
| `wake run resolve <run-id> --succeeded (--outcome <json> \| --outcome-file <path>)` | Records an operator-confirmed, Activity-schema-validated success for an escalated ambiguous Run. |
| `wake run resolve <run-id> --failed --reason <message>` | Records an operator-confirmed failure for an escalated ambiguous Run. |
| `wake self-update` | Safely updates a source installation. |
| `wake maintenance clear --failed` | Explicitly abandons a retained failed self-update maintenance lease and resumes normal intake and dispatch. It refuses an active update lease. |
| `wake --help` / `wake --version` | Shows the authoritative command summary / installed version. |
| `wake ui token` | Creates a single-use login grant valid for ten minutes and prints local/public login links with QR codes. |

## Sandbox commands

| Command | Purpose |
| --- | --- |
| `wake sandbox build` | Generates `docker/Dockerfile` if it is missing and builds the configured image. Wake does not overwrite an existing Dockerfile. |
| `wake sandbox up` / `down` / `update` | Starts, stops/removes, or recreates the sandbox container. |
| `wake sandbox exec [-- <command>]` | Runs a command inside the container; omitting a command opens the configured interactive execution path. |
| `wake sandbox logs [--tail <positive integer>]` | Reads container logs; the default tail length is 200 lines. |
| `wake sandbox setup` | Runs interactive sandbox-owned authentication and git setup. Every CLI (GitHub, Claude, Codex, Cursor, Copilot, Antigravity) uses the same registered adapters and setup service as the web Connections page; it prints an approval URL/code, prompts for a pasted authorization code where the provider needs one, and supports Ctrl-C cancellation. After GitHub auth it sets the sandbox's global git author to the authenticated GitHub account (`<id>+<login>@users.noreply.github.com`), so agent commits are attributed consistently. |
| `wake sandbox resume <sessionId> --cwd <path> --cli <claude|codex|cursor|copilot|agy>` | Manually resumes a known CLI session for debugging. Normal workflow dispatch handles compatible session resumption itself. |

The Dockerfile template is selected from `host.development.mode`: source mode
uses the configured `host.development.repoRoot`; packaged mode uses the
installed package. `host.development.repoRoot` is required for source mode.

`wake self-update` resolves the configured `host.selfUpdate.npm` package's
dist-tag by default. Use `--version <exact-version>` to pin an npm release, or
`--source <repo-root> [--tag <git-tag>]` for a one-off source update without
changing `config.yaml`. `--loop` repeats either form at the selected interval
and writes the result of every check or failure to standard error. Packaged
updates compare releases with the last healthy deployment in the update ledger,
independently of the host CLI version. Already deployed or older versions are
skipped, including with `--force`; force permits retrying a recorded failed release.

`wake self-update clear-bad <tag>` removes one exact tag from the update ledger
under the configured `--wake-root`. It returns `{ tag, cleared }`; an absent tag
returns `cleared: false` without writing. Healthy and pending tags and other bad
tags are preserved. Run this with the same filesystem permissions as the updater.

Candidate image builds retry candidate-specific npm registry 404 and ETARGET
availability failures after 1, 2, and 4 seconds. Exhaustion leaves the release
eligible for a later update attempt; genuine build and health failures still
mark the release bad.

## Operational model

`tick`, `start`, `ui`, `smoke`, `audit`, `correlate`, and `validate-state` are
runtime commands. They operate on the same durable journal, projections, and
configuration selected by `--wake-root`; a tick is not a separate legacy
scheduler. Use `wake doctor` after initialization and sandbox build, and use
`wake smoke` only after selecting a real runner in an execution pool.

## Arguments and recovery

- `wake audit <workItemId>` reads canonical journal facts for that WorkItem,
  rather than relying on a projection, so it remains useful while views are
  rebuilt. It also includes workflow retry facts. State-dependent blocks show
  "blocked, will retry when <streams> change" (for example `resource:<id>` or
  `work:<id>`). PR merge opts in when correlated PR state is missing; policy
  denials still need human action. Five retries are allowed per original blocked
  activation; further changes record exhaustion and leave it blocked. The workflow
  detail API and board payload expose this message as `retryCondition`.
- `wake correlate <resource> <workItemId>` records a manual resource
  correlation in that order. Use it only when normal integration correlation
  cannot establish the intended link.
- `wake run resolve` requires exactly one resolution mode. Success accepts
  exactly one JSON outcome source; failure requires a non-empty reason. The
  Run's Activity validates a successful outcome before Wake records it.
- `wake validate-state [--rebuild-projections]` checks durable state health.
  The optional flag rebuilds projections from the authoritative journal; it
  requires exclusive offline access and does not replace or discard journal
  facts. Stop a host/service resident through its supervisor, run the rebuild
  host-side (with `--no-sandbox` when `docker/Dockerfile` exists), then restart
  through the supervisor. For a sandbox, run `wake sandbox down`, then
  `wake validate-state --rebuild-projections --no-sandbox`, then `wake sandbox
  up`. `wake doctor --rebuild-projections` has the same stopped-resident
  requirement.
- `wake stop` waits for active runs to finish before it stops the resident
  flow. `wake doctor` is the host-side diagnostic to run after initialization
  and after a sandbox build.

Sandbox management commands and ordinary `doctor`, `audit`, and `validate-state`
reads do not register control-plane processors or trigger subscriptions. They
can read container-owned runtime state without write access to `.wake/locks`,
even when triggers are configured. Sandbox management still needs Docker
access and a writable host `logs/` directory. Rebuilds and commands that run
or mutate the control plane retain their runtime locking requirements.

`sandbox update` clears a retained failed self-update maintenance lease through
the replacement container, as its runtime user; the host does not write the
lease. It never clears an in-progress update. To explicitly abandon a failed
lease from the host, run
`wake sandbox exec -- wake maintenance clear --failed --wake-root /wake --no-sandbox`.
Without a sandbox, run `wake maintenance clear --failed` as the runtime-state
owner.

Ordinary `wake doctor` reads volatile processor health from the configured running
API. With authentication enabled it reads existing local credentials and obtains
an API session; it never creates credentials. Degraded processors appear in
`failures`, including the consumer, event id and global position when known.
Healthy processors appear in `notices`. If the API is disabled, unreachable, or
cannot be authenticated, doctor explicitly reports processor health unavailable;
offline diagnostics do not imply healthy processors. Doctor does not start
processors or persist their health. `--rebuild-projections` remains an explicit
state-changing operation requiring a stopped resident.

Processor failures preserve the durable checkpoint and retry in journal order
with capped exponential backoff. Resident processors run independently. One-shot
catch-up waits for all sibling passes before reporting failures. The health API
and UI report degraded processors with their latest attributed error; runtime
failure logs include the original cause and stack the first time a processor
fails or its failure changes; identical repeats log a short line only at each
power-of-ten count. The health `lastError` keeps the original error class and an
attributed, length-bounded message. Processor entries in the health API carry
`kind: "event-processor"`, which doctor uses to select them. Batch failures report the
consumer without inventing a specific event id. One-shot `tick` still skips
triggers, maintenance and delivery when fact catch-up fails.
