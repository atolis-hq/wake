# Web CLI connection proof

Status: implemented and live-verified locally; operator UX/pattern approval pending. First provider: GitHub CLI (gh).

## Outcome and scope

Connect and verify GitHub from Wake's authenticated web UI without a terminal.
Prove the full path from browser to real CLI and persistent sandbox credentials.
Keep the existing terminal setup command using the same GitHub setup capability.
Other runners remain on their existing setup path until this proof is accepted.

GitHub is deliberately the first CLI: it is not an activity runner and therefore
tests whether the abstraction can serve both integrations and agent CLIs.

## Evidence

On 2026-11-28, gh 2.100.0 on this host was probed with an isolated temporary HOME
and GH_CONFIG_DIR, without token environment variables or terminal input:
gh auth login --hostname github.com --git-protocol https --web --skip-ssh-key.
GH_BROWSER and BROWSER were set to /bin/true to suppress a server-side browser.
The process emitted a device code and https://github.com/login/device over pipes
and waited for approval. It was terminated after 12 seconds. No account approval
was performed, and existing credentials were not modified.

The installed help explicitly warns that gh auth status --json can exit zero
despite authentication errors. Verification must inspect typed status data and
perform a bounded gh api user check. File existence and exit zero are insufficient.

Sources:
- https://cli.github.com/manual/gh_auth_login
- https://cli.github.com/manual/gh_auth_status

Host challenge emission and the full sandbox flow are proved. An operator-approved
device login succeeded through the served UI using sandbox gh 2.106.0. A separate
CLI process verified the same identity and git author; after a sandbox restart,
the web connection check and a separate CLI process verified the saved identity
again. Volatile setup state was absent after restart. Copilot is absent on this host.

## Ownership

Introduce a small connections module owning provider-neutral setup contracts,
session lifecycle, timeouts and concurrency policy. Its only domain dependency
is kernel. It exposes public contracts through index.ts. Do not put this policy
in Bootstrap, surfaces, kernel, Runner.start or CliRunnerBehaviour.

The GitHub setup adapter lives in integrations infrastructure and implements the
connections port. Later runner setup adapters live beside runner infrastructure
in execution. Bootstrap constructs the service and adapters and supplies runtime
environment, storage and process primitives. Surfaces present typed operations.
Update manifests and architecture rules for the new dependencies.

Suggested operations are list connections, check connection, start setup,
get session and cancel session. Expose declared capabilities. Do not add an
arbitrary command or terminal-input endpoint to this proof.

## Runtime and credentials

Run the adapter inside the same environment, user and credential home used by
production gh. Normally the UI process is already delegated into the sandbox.
Verify this composition path; do not accidentally authenticate the host when
Wake's activities execute in Docker. Support explicit no-sandbox execution too.

Credentials remain managed by gh in its existing persistent location. No raw
token, credential file or process-output stream enters HTTP responses, Wake's
journal, transcripts, or ordinary logs. Publish only a validated device URL/code,
account identity, timestamps and bounded typed status/error messages.

An environment-provided token can override saved login. Detect that situation
and explain it rather than claiming a browser login changed the effective user.
Support github.com only in this proof; enterprise hosts are a subsequent adapter
configuration capability. GitHub API integration credentials must be checked
separately: do not claim all integrations use the CLI login.

## Session mechanics

Connection state and setup session state are separate. Connection checks return
missing CLI, unauthenticated, authenticated or unknown, with verified identity
and time where available. API failures must distinguish denied credentials from
network/unavailable verification.

Session lifecycle:
starting -> awaiting-approval -> configuring -> verifying -> succeeded.
Provider-specific progress details describe git configuration; shared phases remain provider-neutral.
Any active stage may fail, be cancelled or time out.

Start returns a server-generated session ID immediately. The backend owns the
process; closing the browser or a request does not cancel it. The UI polls the
session, reattaches after refresh, and can explicitly cancel. Terminal outcomes
are retained for a bounded time. Device codes disappear on settlement.

Serialize credential mutation across web and terminal setup using a lock scoped
to the effective credential store and provider, not just a runner ID or Wake root.
Acquire atomically before process launch, hold through configuration/verification,
and release only after process termination. Duplicate starts return the current
session/conflict. A lock owned by another process is reported as busy.

Sessions are operational state, not workflow work items or events. Keep live
challenge data in memory. On server restart do not replay login or report an old
session as successful; the UI explains that setup was interrupted/unavailable and
offers a fresh check. Stale lock recovery must be conservative and tested.
Shutdown terminates child processes; forced-stop behavior must be probed.

Cancellation cannot revoke credentials already written by gh. Report cancellation
as a session outcome and let a fresh check determine current authentication state.
Do not implicitly log out or resume paused runners.

## GitHub adapter

Capture bounded process output internally and parse a narrow device challenge
into typed fields, including across chunk boundaries. Unsupported output fails
with an actionable message. Suppress browser launch on the server; approval takes
place in the operator's browser, without localhost callback forwarding.

After authorization, run gh auth setup-git and configure git author identity using
the existing login/id-to-noreply convention. Preserve the operator's configured git
transport; using HTTPS for the login probe does not justify silently migrating
existing SSH repositories. Final verification checks effective identity.
Show partial failure if login succeeded but git configuration failed.

## UI and API

Add a Connections page with one GitHub card: Check, Connect/Reconnect and Cancel.
Show unverified state initially; never start login automatically. Display the
effective execution environment and account, approval link/code, and typed
progress. Existing runner health may link here later.

Use existing operator-authenticated API routing, JSON command validation and
mutation conventions. State-changing endpoints must reject cross-origin browser
requests as appropriate for existing cookie authentication. Do not place device
codes in URLs, analytics, shared caches or persistent browser storage.

## Proof and completion

Automated coverage exercises chunked challenge parsing, verification failure
despite zero exit, network errors, git configuration failure, cancellation races,
timeouts, duplicate setup from separate processes, redaction and browser refresh.
API tests prove operator authentication and mutation protections. UI tests cover
the real presented states, not just service callbacks.

A composed fake-process test proves production routing reaches the configured
adapter. Then perform one operator-approved live login from the served web UI
inside a disposable Wake sandbox/home, verify the same identity from a separate
CLI process, and verify credentials after sandbox restart.

Do not call the feature proved based only on fake tests or host challenge output.
No PR, deployment, additional provider rollout or issue dispatch is part of this
local proof unless requested.
