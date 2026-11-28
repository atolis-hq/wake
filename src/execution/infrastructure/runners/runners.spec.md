# Runner adapters — Component Specification

---
asOf: 725a0bc
---

## Type, purpose, and scope

Adapter. The runner adapters translate a `RunnerRequest` into an invocation
of an external agent CLI, an arbitrary command, or an in-process fake, and
translate whatever that invocation produces back into an `AgentRunnerResult`.
They are the only place Execution reaches outside the process to carry out
an agent-kind Activity.

## Ubiquitous language

See the module specification for Runner and Runner pool. This component
additionally distinguishes the **transport result** a runner reports
(`succeeded` / `failed` / `cancelled` / `ambiguous`, carried in
`AgentRunnerResult.transport`) from the **process exit** that produced it for a
CLI-based runner (exit code, timeout flag) — the mapping between the two is
this component's own translation, not a pass-through of the OS exit code.

## Responsibilities and boundaries

Runner adapters own invoking CLIs, configured timeouts, external-execution
identity, cancellation, and final transport results. Execution selects a runner;
the agent Activity handler translates its generic result into an Activity outcome.
Vendor JSON stays private to the adapter: only generic output, session identity,
and complete usage leave this component. Adapters never decide workflow routes.

## Core policies, invariants, and behaviours

**Shared CLI runner contract** (`claude-cli`, `codex-cli`, `cursor-cli`,
`copilot-cli`, `antigravity-cli`, `command`)

- Every CLI-based runner MUST spawn its configured command as a real OS
  process, without a shell, using the request's `workspacePath` as its
  working directory when one is given.
- Every out-of-process invocation MUST be bounded by a wall-clock timeout
  that kills the child process when it is exceeded; production wiring
  always resolves a positive timeout for a configured runner (30 minutes
  unless the operator sets a different value), but the underlying runner
  factory itself accepts an absent timeout and enforces none if constructed
  without one — the guarantee holds because Bootstrap always supplies the
  resolved configuration value, not because the adapter enforces a minimum.
- On a timeout, the runner MUST report transport `failed` with failure kind
  `timeout` and a message naming the configured timeout; this is a
  transport-level failure only — the timeout does not by itself invoke
  Execution's cancellation protocol, and the Run's own transport status
  becomes whatever the Activity handler subsequently returns for it.
- On a clean exit with code zero and no timeout, the runner MUST report
  transport `succeeded` with captured standard output as `output`, unless its
  concrete adapter recognises a valid vendor result and replaces it with that
  result's generic output. Unrecognised or malformed successful stdout stays
  raw, except for adapters requiring a final result. Claude: it takes its last `result` event as authoritative
  (output, session id, usage) and, when exit 0 carries no usable final result,
  fails with kind `claude-no-final-result` rather than publishing the envelope. On any other exit, the runner MUST report transport `failed`
  with failure kind `process-exit` and a message drawn from standard error,
  or the exit code when standard error is empty.
- Aborting the request's signal (from a cancellation request) MUST kill the
  child process. A killed process is still resolved through the same
  succeeded/failed exit-code branching as any other exit — the CLI runner
  contract does not produce a `cancelled` transport result for an aborted
  invocation.
- `RunnerRequest` makes `model` and `effort` portable selection controls;
  each concrete adapter maps only the controls it supports into its own vendor
  syntax and omits unsupported controls. The `claude-cli`, `codex-cli`,
  `cursor-cli`, `copilot-cli`, and `antigravity-cli` variants build their vendor-specific fresh or resumed arguments
  from the request's full `prompt`, `model` when present, and optional opaque
  `resumeSessionId`. Codex additionally maps a requested `effort` to
  `-c model_reasoning_effort=<effort>`; Claude maps it to `--effort <effort>`;
  Copilot maps it to `--reasoning-effort <effort>`; Cursor omits it because it has no mapping. `RunnerRequest` also declares `maxTurns` and `allowedTools`;
  only Claude forwards its established turn/tool options. The `command` variant
  ignores the request entirely and always invokes its configured command with
  its configured static arguments, so it does not forward the request's prompt,
  model, effort, or any other field.
- The external-execution identity reported for a CLI-based runner MUST use
  the request's own `runId` as the identity's `id` — not an OS process id —
  with kind `process`. This is what Recovery's inspector later receives to
  find the real execution again.
- A concrete adapter MUST never expose its raw vendor response object. It may
  return a session id and token/cost fields only through the generic result
  contract, and only when it can establish a complete corresponding count.
- Codex's `turn.completed` usage is a cumulative snapshot when a session is
  resumed. When Execution supplies a `usageBaseline`, its adapter MUST convert
  that snapshot to this invocation's usage by subtracting the baseline. With
  no baseline, the adapter reports the final cumulative snapshot; with a
  supplied baseline that cannot safely be subtracted, it reports no generic
  usage. Claude's parsed JSON usage remains per invocation and is not
  baseline-adjusted. Copilot reports usage only through a per-invocation
  `--usage-output-file` report whose `modelMetrics` are a cumulative session
  snapshot summed across models; its adapter reads and removes that file and
  applies the same baseline rule as Codex. Both report an input count that
  includes cached tokens (Codex: `cached_input_tokens`,
  `cache_write_input_tokens`), so each adapter reports input net of cache reads
  and writes, and no usage if the cached counts exceed it. Codex's
  `reasoning_output_tokens` is assumed part of `output_tokens`. The usage total
  sums every reported counter (input, output, cache read and write), keeping
  each for a breakdown. Adapters record a reported cost only, never estimate.
- Copilot silently drops MCP servers its account policy does not permit and
  still exits with code zero. When a request carries `mcpServers` and
  Copilot's own loaded-server report shows a requested server absent or not
  connected, its adapter MUST report transport `failed` with failure kind
  `runner-mcp-unavailable` instead of `succeeded`. With no loaded-server
  report in the output it reports nothing extra rather than guess.
- An adapter MAY hold per-invocation state, such as a temporary file, that is
  prepared before the process starts and released exactly once however the
  invocation ends, including a failure to start; release is best effort.
- A failed resume is never retried as a fresh invocation. Adapters do not
  detect or classify unavailable-session IDs from vendor output. Timeouts,
  cancellation, unavailable sessions, and every other failed or unclassified
  resume attempt are returned once without replay.

**Fake runner**

- The fake runner MAY be constructed with a `FakeScenarioResolver`; when
  none is supplied it defaults to a resolver that never matches anything.
  When the request carries a `context` (runner name, action, and activation
  ordinal), the fake runner MUST look up a scenario keyed by that triple
  before falling back to its legacy sentinel-marker behaviour.
- When a scenario matches, the fake runner MUST wait the scenario's
  resolved delay before resolving, and MUST report the scenario's own
  `outcome` (and, when present, its `displayBody`) as the encoded sentinel
  `status`. A `FAILED` outcome with no scenario-specified `retrySafety`
  still defaults to `retrySafety: 'safe-to-retry'`, matching the legacy
  marker path below.
- A zero-delay resolution (no scenario matched, or a matched scenario whose
  delay is `0`) MUST resolve immediately without observing the abort
  signal, and MUST always report transport `succeeded` — the fake runner
  never itself reports a transport-level failure in this case. With no
  scenario matched, it selects a sentinel `status` of `FAILED`, `BLOCKED`,
  or `DONE` by checking the request's prompt text for the literal markers
  `[fake:failed]` and `[fake:blocked]` (defaulting to `DONE`), and encodes
  that status as its `output`, so sentinel failure/block outcomes are
  exercised without a transport failure.
- A nonzero scenario delay MUST observe the abort signal while waiting: an
  abort during the wait MUST reject the execution's `result` promise
  instead of resolving it, rather than produce a transport-level
  `cancelled` result — no adapter in this component ever reports transport
  `cancelled`.
- The fake runner never reports an external-execution identity, so Recovery
  is never engaged for a fake-runner Run.

**Fake scenario resolution** (`fake-scenarios.ts`)

- Parsing a scenario file MUST validate it against a strict schema
  (`schemaVersion: 1` plus a `rules` list) and MUST reject a file
  containing two rules with the same `name`. A `retrySafety` value MUST be
  rejected on any rule whose `outcome` is not `FAILED`.
- Resolving a match MUST return the first configured rule whose `when`
  matches the given runner name and action exactly, and whose `when.occurrence`
  is either absent or equal to the given activation ordinal; no match
  returns nothing rather than a default scenario.
- A rule's `afterMs` MAY be a fixed positive integer, or a `{min, max,
  seed}` range; a range MUST resolve to a value deterministically derived
  from the seed and the matched runner name, action, and occurrence — the
  same match against the same rule always resolves to the same delay.
- Loading and validating `fake-scenarios.yaml` into this contract is owned
  by Bootstrap, not this component; see its own specification.

**Runner pool resolution**

- Resolving a pool MUST reject when the named pool is not configured.
  Within a configured pool, resolution MUST return the first candidate name
  not present in the caller-supplied ineligible set, and MUST reject when a
  listed candidate name has no registered runner, or when every candidate
  in the pool is ineligible.

## Conceptual schema

**RunnerRequest**

| Field | Type | Description |
| --- | --- | --- |
| `runId` | Run identity | Identifies the invocation; used as the CLI-based runners' external-execution identity. |
| `prompt` | string | The rendered prompt text. |
| `context` | `{runnerName, action, activationOrdinal}`, optional | Supplied by the Execution service when a runner was resolved; read only by the fake runner, to match a scripted scenario rule. No CLI-based runner reads it. |
| `model` | string, optional | Overrides the runner's own default model, when the adapter reads it. |
| `effort` | string, optional | Portable generic reasoning-effort selection. Each adapter maps it only when it has a vendor-specific syntax; Codex maps it to `model_reasoning_effort`, Claude and Antigravity map it to `--effort`, Copilot maps it to `--reasoning-effort`, and Cursor omits it. |
| `workspacePath` | string, optional | Working directory for a spawned process. |
| `allowedTools` | list of string | Claude forwards its established tool option; Codex, Cursor, Copilot, Antigravity, and fake adapters do not read it. |
| `maxTurns` | integer, optional | Claude forwards its established turn option; Codex, Cursor, Copilot, Antigravity, and fake adapters do not read it. |
| `resumeSessionId` | string, optional | Opaque prior-session reference selected by Execution only when the resolved adapter declares resume support and its configured runner identity matches the prior session. Claude, Codex, Cursor, Copilot, and Antigravity each pass it in their own vendor-supported resume shape while still forwarding the complete current prompt; generic command and fake runners do not manufacture or interpret it. |
| `usageBaseline` | `{input, output, cacheRead?, cacheWrite?}`, optional | Previous per-invocation usage totals selected by Execution for the resumed session. Codex, Copilot, and Antigravity consume it, subtracting it from their cumulative resumed-session snapshot to report this invocation's delta. |

**AgentRunnerResult**

| Field | Type | Description |
| --- | --- | --- |
| `transport` | closed vocabulary: `succeeded` / `failed` / `cancelled` / `ambiguous` | What happened to the invocation. Current adapters only ever report `succeeded` or `failed`; `cancelled` and `ambiguous` are permitted by the contract for a future adapter (for example a remote-session runner able to ask a provider directly) but unreached by any adapter read here. |
| `output` | string | Raw captured standard output when no structured vendor result is recognised; otherwise the adapter-private parsed generic answer; or the encoded sentinel (fake). |
| `runner` | string | The runner's own name, echoed onto the result. |
| `model` | string, optional | Echoed back when the request specified one. |
| `sessionId` | string, optional | Opaque generic session reference returned by a concrete vendor adapter when present in recognised output. |
| `tokenUsage` | Token usage, optional | Generic complete token/cost fields returned by a concrete vendor adapter when recognised; partial counts are omitted rather than defaulted. |
| `failure` | `{ kind, message }`, optional | Present on a non-`succeeded` transport; `kind` is an open string (`timeout`, `process-exit`, or provider-specific values such as `provider-quota-exceeded`), not a closed vocabulary. |

**Fake scenario rule** (validated from an operator-supplied scenario file)

| Field | Type | Description |
| --- | --- | --- |
| `name` | string | Unique label for the rule within its file; a duplicate name fails validation. |
| `when.runner` | string | Matches the invoking runner's configured name. |
| `when.action` | string | Matches the Activity's action/template name. |
| `when.occurrence` | positive integer, optional | Matches a specific activation ordinal; absent matches any ordinal. |
| `afterMs` | positive integer, or `{min, max, seed}` | Delay before the fake runner resolves; a range resolves deterministically from `seed` plus the matched runner/action/occurrence. |
| `outcome` | closed vocabulary: `DONE` / `REJECTED` / `BLOCKED` / `NEEDS_CLARIFICATION` / `FAILED` | The sentinel status the fake runner reports. |
| `retrySafety` | closed vocabulary: `safe-to-retry`, optional | Only valid when `outcome` is `FAILED`. |
| `displayBody` | string, optional | Overrides the sentinel envelope's default display text. |

## Dependencies and system role

- `node:child_process` — the external effect boundary every CLI-based
  runner spawns through.
- Execution service (depends on) — resolves a runner from the registry and
  invokes `.start()` exactly once per attempt of an agent-kind Activity,
  translating the returned identity and result into recorded Run facts.
- Bootstrap (depends on) — the only place a named `agentRunners` config
  entry is turned into a concrete runner instance and placed into a
  `RunnerRegistry`, always supplying the configuration-resolved timeout;
  also the only place that loads and validates an optional
  `fake-scenarios.yaml` into a `FakeScenarioResolver` via
  `parseFakeScenarios`, then constructs each `fake`-kind runner with it.
- Recovery (indirectly depends on) — the external-execution identity a
  CLI-based runner reports is what an `ExternalExecutionInspector` is later
  given to find the real process again after a crash.

## Decisions, exclusions, and deferred capability

- The `command` runner forwards no part of the request to its process; it is
  only useful for a fixed, request-independent command.
- No adapter streams partial output; the full captured output is only
  available once the underlying process or fake invocation has fully
  settled.
- Resume failure never causes a fresh-session fallback. Vendor adapters do
  not classify unavailable-session signals, including free-form stderr; all
  resume errors follow the normal failed/ambiguous Run path without replay.
- Antigravity uses nested stream-json results, rejects non-SUCCESS, structured permission denials,
  missing final answers and changed resume IDs. Its usage is cumulative, input
  excludes cache reads, and thinking is included in output. It subtracts the
  supplied baseline without estimating cost or classifying unobserved quota errors (Antigravity classifies the observed `Individual quota reached` result error as `provider-quota-exceeded`).
- Antigravity injects workspace `.agents/mcp_config.json` through prepare/cleanup,
  refuses existing config and overlapping workspace invocations, and removes only
  its own file after every exit. Workspace-less MCP invocations use an isolated
  temporary working directory containing the config, removed after success or failure.
  Failed MCP startup has no structured CLI signal.
  Read-only write_file denial does not prevent shell writes. Auth remains a failure.
- Fake scenarios have no consumption: the same matching context can resolve the
  same rule repeatedly without advancing state.
