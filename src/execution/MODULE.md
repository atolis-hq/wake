# execution

## Purpose
Runs, dispatch, runners, workspaces, supervision, and recovery.
## Owns
Run lifecycle, leases, runners, workspaces, cancellation, results, transcripts,
and live run-outcome reports and summary metrics.
## Does not own
Workflow transitions, provider policy, or global selection.
## Invariants
Workspaces are optional; attempts never decide workflow state.
Run events are tied to Run streams; activation claim events are tied to activation streams.
Delegated execution selects the recorded Repository Resource explicitly. New
writable branches start at the assignment's pinned source commit; the logical
PR base is separate. Workflows without an assignment keep the clone default for
new branches. Existing branch workspaces retain their branch and dirty
state. A durable upstream-refresh receipt can authorize a new source pin in the
same repository and branch; the checkout stays intact for agent assessment, and
completion verifies that HEAD contains the refreshed base. Run preparation records the assignment, Run start records the checkout,
and successful completion records the resulting HEAD. Read-only reviews in the
same orchestration group use that implementation HEAD, including watch children.
Candidate QA acquires all selected repository leases in deterministic resource-ID order,
checks every checkout against its pinned revision, and releases all leases after partial
failure or Run settlement. Retained refs are re-resolved during acquisition; missing or
moved refs cannot prepare even if the commit is cached locally. Read-only leases may
advance to a later authorized candidate while writable assignment identity stays fixed.
Run start records the candidate and exact prepared repository paths/revisions, and QA
starts a fresh session with the configured recipe, criteria and contributing references.

Multi-output delegated Runs lease separate branches for each named change. Started and
successful Run facts retain each output workspace, repository pin and observed HEAD.
Review checkouts follow each branch independently, and recovery protects every sublease.
Maintenance keys include the output name so one child can retain several PR branches.

## Public contracts
`index.ts` is the only public entry.

Runner usage: `RunnerUsageReader` (`contracts/runner-usage.ts`) is a port for live
provider quota readings, one adapter per CLI under `infrastructure/usage/`. Readers
receive credential homes resolved once in Bootstrap (shared with Connections setup), never refresh tokens, and
report a closed `RunnerUsageUnavailableReason` instead of a zero. The service keeps an
in-memory 10 minute cache; the gateway applies a 15 s timeout and a per-credential
(SHA-256 keyed) back-off on 429 honouring `Retry-After`. Readings are not events or
projections and do not affect `RunnerPaused`/`resumeAt`. They live here because
`connections` owns no provider protocols or credentials. The Claude, Codex, Cursor and
Copilot readers are unverified against a live login and fail closed to `unavailable`.
## Configuration
Uses strict root `transcripts`: opt-in `enabled` defaults to `false` and
non-negative `retentionMs` defaults to `86400000` (24 hours).
## Relations and events
Owns `execution.` events and `run.` relations.
## Failure and recovery
Leases and result envelopes make recovery explicit. Transcript capture is
filesystem-only; post-close marker/sweep maintenance pauses with dispatch and
retries operational filesystem failures on later ticks.
## Extension rules
Concrete adapters stay in infrastructure and Bootstrap wires them. CLI authentication
adapters implement the separate connections port; runner execution contracts do not
carry operator setup sessions.
## Scenarios
E2E-RUN-001, E2E-RECOVERY-001, E2E-OPS-TRANSCRIPT-001.

Governed parent maintenance leases the original child branch workspaces in deterministic
child identity order and releases partial acquisitions on failure. New workspaces start at
the selected output revision. A prior ambiguous child or maintenance writer must be
reconciled before another writer acquires the branch. Run start records every target/path;
maintenance never transfers branch or PR ownership to the parent.

Explicit completed-child review recovery carries a journal-derived review subject
through the dispatch port. Read-only acquisition pins that subject's commit rather
than the previous implementation Run's HEAD. The resulting Run records the actual
checkout revision, which must match the requested subject for output qualification.
