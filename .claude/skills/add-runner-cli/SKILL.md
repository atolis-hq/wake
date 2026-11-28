---
name: add-runner-cli
description: Use when adding another subscription-login agent CLI runner to Wake, from headless probes through adapter wiring, sandbox setup, tests, and reference documentation.
---

# Add Runner CLI

## Overview

Wake runs subscription-login CLIs headlessly behind Execution's generic runner
contract. Adding one means proving its actual behaviour, then connecting the
adapter, configuration, sandbox, and operator surfaces. Real output is the
evidence; a fixture that repeats an assumption can make a broken adapter pass.

## When to use

- Add the next agent CLI, or assess whether it can satisfy Wake's runner contract.
- Extend an adapter after discovering different resume, usage, or MCP behaviour.

## Procedure

### 1. Discover the current implementation and choose a reference

Read `AGENTS.md`, then Execution's `MODULE.md`, `module.json`, `index.ts`, and
`src/execution/contracts/runner.ts`. Read the shared runner and relevant contracts
before editing. Discover touchpoints by searching the most recently added kind:

```bash
git grep -n -i 'CopilotCli\|copilot-cli' -- src test docker README.md docs .github
git grep -n -i 'copilot' -- src test docker README.md docs .github
```

Replace the search terms with the newest kind next time. Inspect current-state
matches; exclude historical designs, reports, archives, and plans from decisions.
The categories below are cross-checks, not an exhaustive file-edit checklist.

In `src/execution/infrastructure/runners/`, prefer the main CLIs: `codex.ts`
for JSONL events and cumulative resumed usage, `claude.ts` for stream-json.
`copilot.ts` is the newest reference for per-run `prepare`/`cleanup`,
`rejectSuccessfulExit`, `unparsedSuccessFailure`, and per-run MCP injection.
Cursor is lowest priority; do not use it as the template. Read `cli-runner.ts`,
`usage-baseline.ts`, `runner-json.ts`, `mcp-config.ts`, and `runners.spec.md`.
Follow reference adapters rather than copying their code wholesale.

### 2. Arrange safe probes before coding

Ask the user before spending their subscription usage. Once authorized, use the
cheapest model and tiny prompts in disposable workspaces. Record CLI version,
invocation, stdout, stderr, exit code, and observed effects; keep real output
verbatim as test fixtures, excluding secrets from committed evidence.

A bring-your-own-provider environment with a local mock model server helped the
Copilot resume/quota/MCP experiments. Mocks also hid shell writes in read-only
mode, inclusive input tokens, silent MCP drops, and MCP spawn failures. Always
do at least one real-service run each for fresh, resume, MCP, unauthenticated,
and read-only behaviour. If authorization or access prevents a probe, record
the gap explicitly; do not describe mock coverage as real-service verification.

### 3. Probe the CLI contract and record the lessons

Each item needs an observation and its consequence for the adapter:

- **Headless invocation:** Wake spawns with stdin closed and no TTY. Match that
  environment: `codex exec` waited at "Reading additional input from stdin"
  until stdin was closed; use `< /dev/null` for manual probes.
- **Output shape:** distinguish single JSON from JSONL and locate the final
  answer and session id. Copilot's JSON output mode is actually JSONL; names
  alone are insufficient. Capture actual events verbatim for parser fixtures.
- **Prompt passing:** test a prompt starting with `-` so it cannot become an
  option. Prefer the equals form where supported; Copilot uses `--prompt=<text>`.
- **Resume:** establish the flag and where the session id comes from. Codex and
  Copilot return cumulative usage snapshots on resume; subtract the supplied
  baseline with `usageSinceBaseline`. Claude usage is per invocation. A failed
  resume must not silently replay as a fresh run.
- **Token semantics:** Wake sums input + output + cacheRead + cacheWrite.
  Codex `input_tokens` and Copilot `inputTokens` include cached tokens: report
  input net of cache reads and writes. Claude's `input_tokens` excludes cache.
  Both Codex and Copilot adapters originally double counted cache. Codex even
  read nonexistent nested fields, mirrored by its own wrong fixtures; real
  Codex emits flat `cached_input_tokens` and `cache_write_input_tokens`.
  Compare Wake's summed total with the CLI's own total using real output,
  not fixtures you invented. Reasoning-token fields are assumed included in
  output, not a separate counter; retain that uncertainty in verification.
- **Exit zero without doing the work:** Copilot silently drops policy-blocked
  or unspawnable MCP servers yet exits 0. Its loaded-server report lists them
  absent or with `status: 'failed'` and an `error`; `rejectSuccessfulExit`
  handles this. `unparsedSuccessFailure` handles no final assistant message.
  Deliberately try a nonexistent MCP command, an unauthenticated run, and a
  denied permission. Look for permission soft-deny behaviour, not just exits.
- **Authentication:** determine headless login, file versus keyring credentials,
  and unauthenticated exit code/stderr. `wake sandbox setup` runs login
  interactively once; verify credentials persist through the sandbox home.
  Auth pausing from #1057 is Claude-only today; other adapters report plain
  `process-exit` failures with the CLI's message. Do not assume common pausing.
- **Quota/rate limit:** classify only structured error events, never regex over
  agent prose, and never auth/policy errors as quota. Copilot's structured error
  categories distinguish these. If a real quota error cannot safely be captured,
  say so in the PR and ship without classification rather than guess a pattern.
- **Read-only:** attempt a write in a disposable workspace and inspect the
  filesystem. Copilot's `--excluded-tools` removes edit tools but its shell
  still wrote a file. Claude and Codex do not enforce read-only at the CLI
  either. Document the actual boundary; do not promise filesystem enforcement.
- **Per-run MCP:** find a flag, a config file, or neither. Copilot injects it
  with `--additional-mcp-config`. If only files work, write/remove a unique
  per-run file through `prepare`/`cleanup`. If neither works, omit
  `supportsEphemeralMcp`; such runners are skipped for artifact-capable activities.
- **Controls and context:** verify model and effort flags, whether `AGENTS.md`
  loads, and whether hooks exist. Existing adapters differ in supported controls;
  do not infer capabilities from another CLI's similar-looking options.
- **Installation:** establish npm global versus curl installer, installation
  under `/home/wake`, image-size impact, and disabling auto-update. The images
  already use both installer styles; Copilot passes `--no-auto-update`.

### 4. Implement the adapter and follow discovered touchpoint categories

Use a command-args builder, an output parser, and a structured failure classifier
following `copilotCommandArgs`, `parseCopilotOutput`, and `classifyCopilotFailure`.
Export constants for new failure kinds instead of magic strings. Declare
capability flags once through `cliRunner`. Use its per-run lifecycle for files;
keep state isolated across concurrent invocations and clean up after all exits.
Preserve configured timeouts and cancellation; workflow policy owns retries.

For each category, search the current kind again and check the canonical owner:

- **Vocabulary/schema:** `RunnerKind` in `src/execution/contracts/vocabulary.ts`;
  `executionConfigSchema` in `src/execution/contracts/config.ts`.
- **Composition:** registry switch in `src/bootstrap/runner-registry.ts`, and
  the adapter under `src/execution/infrastructure/runners/`.
- **Public boundary:** `src/execution/index.ts`. Issue #1091 tracks adapters
  widening this surface; keep new public names to the factory and vocabulary
  other modules must compare, rather than exporting every internal helper.
- **Sandbox images:** `docker/Dockerfile.runtime`,
  `docker/Dockerfile.runtime.packaged`, and both embedded copies in
  `src/bootstrap/initialise.ts`; keep installation behaviour aligned.
- **Scaffold/operator guidance:** runner entry and generated SETUP guidance in
  `src/bootstrap/initialise.ts` for `wake init`.
- **Interactive login:** `src/surfaces/cli/commands/sandbox-setup.ts` for
  `wake sandbox setup`; verify persistence rather than mounting whole configs.
- **Manual resume/usage:** `src/surfaces/cli/infrastructure/sandbox-resume-command.ts`
  and `src/surfaces/cli/commands/sandbox.ts`. Search their tests and usage text:
  `test/unit/surfaces/sandbox-resume-command.test.ts`,
  `test/integration/surfaces/sandbox.test.ts`, and
  `test/integration/surfaces/cli-main-contract.test.ts` are current anchors.
- **Reference docs:** README.md's supported-CLI list, `docs/configuration.md`,
  `docs/getting-started.md`, `docs/cli.md`, and `docs/runner-comparison.md`'s
  capability matrix. Check claims against probes, not other documentation.
- **Specifications:** `src/execution/infrastructure/runners/runners.spec.md`
  (keep below 250 lines) and `src/bootstrap/runner-registry.spec.md`.
- **Tests:** discover parser, schema, registry, sandbox, and process coverage
  through the current kind and capability symbols, not only the adapter name.

### 5. Prove behaviour with deterministic tests and an independent review

Follow `test/integration/execution/copilot-runner.test.ts`: tiny fake executable
CLI scripts in a temporary directory exercise a real spawned process without
tokens. Use real captured output for parsing and usage assertions. Follow
`test/integration/execution/copilot-runner-cleanup.test.ts` and
`test/integration/execution/cli-runner-lifecycle.test.ts` for cleanup on success,
nonzero exit, timeout, abort/cancel, parser failure, start failure, and concurrency.

Cover dash-leading prompts, fresh/resumed usage totals and invalid baselines,
MCP drops/spawn errors, no final answer, and auth/policy versus quota errors.
Mutation-check critical guards: temporarily delete a guard, confirm its focused
test fails, then restore it. Recommend an independent review pass: one found
real defects in the first Copilot adapter despite passing tests and mocks.

### 6. Verify and report evidence separately

Run focused tests first, then `npm run verify:agent`, `npm run knip`, and
`npm run check:workspace-packages`. CI runs knip and the package check too.
Respect lint budgets: 300 lines/file, 80/function (excluding blank/comment
lines), and complexity 12. Check the current lint configuration for exceptions.

The CI `e2e` job can flake on timing (#1092). Try `gh run rerun --failed` once
and compare with local `npm run test:e2e` before digging further; persistent
failures still need investigation. In the PR description, separate real-service
verification from mocks/fakes and unverified claims, including quota evidence,
read-only limits, installation checks, and any tests left to CI.

## What this skill does not do

- Authenticate to a service for the user, spend subscription usage without
  permission, make terms-of-service/legal judgements, or choose which CLI to add.
- Reopen ACP or API-key routes: those were deliberately shelved because Wake
  runs subscription-login CLIs headlessly.
