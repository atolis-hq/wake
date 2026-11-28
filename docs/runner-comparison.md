# Runner comparison

Wake chooses runners through `execution.agentRunners` and ordered
`execution.runnerPools`; a workflow stage names a pool, not a CLI. Every
runner implements the same Execution `Runner` contract: it starts an external
execution, exposes cancellation, returns a normalized transport result, and is
protected by the configured wall-clock timeout. See
[Configuration](configuration.md) for runner definitions and pools.

## Shared behaviour

Claude, Codex, Cursor, Copilot, Antigravity, command, and fake runners all receive the rendered
prompt, optional model/effort, workspace details, a resume session identifier,
and the same cancellation signal. Wake records the selected runner, its model
metadata, lifecycle, reported session identity, raw runner result, and final
normalized Activity outcome in durable Run facts.

Process runners time out after 10 minutes without stdout or stderr activity
(`runnerTimeouts.idleMs: 600000`) or after 2 hours in total
(`runnerTimeouts.hardMs: 7200000`), then allow 30 seconds for graceful
cancellation before escalation. A timeout or non-zero process exit is a failed
transport result, not a successful workflow outcome. A successful runner response
may report `DONE`, `REJECTED`, `BLOCKED`, `NEEDS_CLARIFICATION`, or `FAILED`.
The Activity normalizes `NEEDS_CLARIFICATION` to the existing `blocked` outcome,
retaining its distinct raw sentinel for display; Orchestration then applies the
configured workflow route.

Claude idle supervision observes streamed assistant, tool-result, and partial
provider events. Progress is discarded after observation; only the final result
is decoded for response text, session identity, and usage. Retained final
output is bounded to 1 MiB. Oversized progress records are discarded through the
next newline with bounded memory, without terminating the run. Lease renewals and host timers do not count as activity.
A silent Claude process still reaches the idle deadline; progress does not extend
the hard deadline or prevent explicit cancellation. Cancelled Run diagnostics
retain the cancellation reason even if a runner result arrives later. Late results
remain journal evidence and do not replace terminal history. Attempt failures use
the configured workflow recovery policy and do not cancel the WorkItem.

Plain-text results require a marker such as `[[STATUS: DONE]]`. Markers are
recognized anywhere in output, including before trailing prose. The last marker
is authoritative: an unrecognized status yields `invalid-agent-result` without
fallback. Supported statuses are `DONE`, `REJECTED`, `BLOCKED`,
`NEEDS_CLARIFICATION`, and `FAILED`. Missing markers, legacy bare statuses
on the final line, and status tokens appended to prose are invalid.

Structured JSON results (for example `{"status":"DONE","displayBody":"Finished"}`)
are parsed first and preserve their existing validation and result data. Markers
inside JSON do not override its status. Persisted outcomes remain compatible.

Execution uses the same status translation for recorded run outcomes and
publication. Plain-text display text removes status markers while retaining
prose and artifact fences. Fenced `wake-result` blocks alone do not satisfy
the plain-text marker contract. When upgrading, update configured custom prompts
to request the marker alongside the parser update; shipped templates and newly
initialized roots already include it.

## CLI capability matrix

| Capability | Claude (`claude-cli`) | Codex (`codex-cli`) | Cursor (`cursor-cli`) | Copilot (`copilot-cli`) | Antigravity (`antigravity-cli`) |
| --- | --- | --- | --- | --- | --- |
| Structured output | `--output-format stream-json --verbose --include-partial-messages` | `exec --json` JSONL | `--output-format json` | `--output-format json` JSONL | `--output-format=stream-json` NDJSON |
| Resume | `--resume <session>` | `exec ... resume <session>` | `--resume=<session>` | `--resume=<session>` | `--conversation=<id>`; rejects changed result ID |
| Model | `--model` | `--model` | `--model` | `--model` | `--model` |
| Effort | `--effort` | `-c model_reasoning_effort=<value>` | No adapter flag | `--reasoning-effort` | `--effort` |
| `maxTurns` | `--max-turns` | No adapter flag | No adapter flag | No adapter flag | No adapter flag |
| `allowedTools` | `--allowedTools` | No adapter flag | No adapter flag | No adapter flag | No adapter flag |
| Always-blocked tools | `--disallowedTools ScheduleWakeup` (a pending wakeup keeps `claude -p` alive after the agent finishes) | None | None | None | None |
| Read-only workspace | Prompt/tool policy only | `--sandbox workspace-write` | `--mode ask` | `--excluded-tools=edit,create` (a guard, not a sandbox: shell commands can still write) | `write_file(*)` deny rule; shell can still write |
| Branch workspace | Prompt/tool policy only | `--sandbox danger-full-access` | `--force` | `--allow-all` | `--dangerously-skip-permissions` |
| Session id parsing | JSON `session_id` | JSONL `thread.started.thread_id` | JSON `session_id` | JSONL `result.sessionId` | Nested `result.conversation_id` |
| Token usage parsing | JSON `usage` and cost | JSONL `turn.completed.usage` (input net of cached tokens), resume-baselined | JSON `usage` | `--usage-output-file` `modelMetrics`, resume-baselined | Nested `result.usage`, cumulative, resume-baselined; cache additional to input |
| Trusted per-run Wake MCP | Yes (`--mcp-config`) | Yes (one-run `-c mcp_servers.*` override) | No; skipped for artifact-capable activity dispatch | Yes (`--additional-mcp-config`); fails the run if Copilot drops the server | Workspace `.agents/mcp_config.json` via prepare/cleanup; no connection telemetry |

`allowedTools` and `maxTurns` in a prompt template are therefore portable
metadata but are enforced at the CLI boundary only by Claude. Codex, Cursor, and
Copilot still receive the prompt instruction and are bounded by the outer execution
timeout. Choose a runner pool based on the enforcement level your stage needs,
not merely model preference.

## Workspace policy

Wake owns workspace acquisition; a runner only receives the resulting path and
mode. `workspace: none` does not pass a workspace mode. For a read-only or
branch workspace, Codex maps the mode to its sandbox setting, Cursor maps it
to `ask` or `--force`, and Copilot removes its file-editing tools for read-only
workspaces (its shell tool can still write, so state the boundary in the prompt).
Claude does not derive a filesystem sandbox mode from
the workspace setting; use its allowed-tool policy and a prompt that states the
boundary.

No runner is entitled to choose a workspace, pool, workflow transition, or
provider action. Keep those decisions in workflow configuration.

## Resume and fallback

Execution may select a compatible terminal session for a primary-stage
Activation when its session policy permits resumption. A compatible session is
from the same CLI adapter kind; a `fresh` policy never resumes one. If the
first runner is paused, Wake falls sideways to the next configured member
of that same pool. It never silently changes to a different pool.
Artifact-capable agent runs also require trusted ephemeral MCP injection:
Claude, Codex, and Copilot receive Wake's run-bound configuration directly,
while Cursor and generic command runners are ineligible for those runs.
Copilot silently skips MCP servers its account policy blocks, so its adapter
checks Copilot's loaded-server report and fails the run with
`runner-mcp-unavailable` when Wake's server did not connect.

## `command` and `fake`

`command` runs exactly the configured executable and argument list, without
adding a CLI protocol. Use it for a runner that already conforms to Wake's
expected result contract or for controlled integration environments.

`fake` is a deterministic zero-token runner intended for local tests, initial
Wake-home scaffolds, and configuration verification. Keeping it in a pool is a
safe way to exercise workflow composition before enabling a real CLI.

## Sandbox credentials

Mount only credential files that a runner needs through
`host.sandbox.extraMounts`; do not bind-mount an entire CLI configuration
directory. The generated `SETUP.md` explains the supported narrow mounts and
their read-only trade-offs. Run `wake sandbox setup` to configure credentials
inside the sandbox and `wake smoke` to exercise the configured default pool.

Runner authentication failures pause the runner until an operator restores credentials
and resumes it. The runners API and Health UI show the pause cause and reason. Wake
retries the interrupted activation within its original pool without spending workflow
retry or watch budget. An exhausted pool leaves its activation pending while other
eligible work continues; authentication pauses have no timed resume or probe loop.
