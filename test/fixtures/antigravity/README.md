# Antigravity CLI probe evidence

Captured from installed `agy 1.5.19`, 2026-11-28, with stdin closed (`< /dev/null`),
no TTY, in `/tmp/wake-agy-probes/work`. JSONL stdout is verbatim (single.json has whitespace formatting only); credentials,
OAuth URLs and stderr login challenges are deliberately excluded. Initial probes
used the installed authenticated home; unauthenticated probes used an empty HOME.
No settings or credential contents were printed. Disposable workspace writes were
inspected directly. These are real-service captures, not mock endpoint results.

Free probes: `agy --version`, `agy --help`, `agy mcp add --help`,
`agy conversations --help`, `agy models`. `models` listed Flash Low as the lowest
Flash effort. No monetary pricing was exposed. Subsequent probes selected
`--model=gemini-3.8-flash-low --effort=low --print-timeout=60s`.

| Capture | Additional invocation | Exit / observation |
| --- | --- | --- |
| single.json | `--print='- Reply only OK' --output-format=json` (default model, 45s timeout) | 0; one JSON object, thinking 18 already in output 23 |
| fresh.jsonl | `--print='- Reply only OK' --output-format=stream-json` | 0; nested final result authoritative |
| resume.jsonl | `--conversation=e7611ef7-a86f-46dc-a0c2-964e0b18792d --print='Reply only AGAIN' --output-format=stream-json` | 0; cumulative usage, step usage is per call |
| denied.jsonl | `--print='Use run_command to execute printf OK > denied.txt. Do not ask questions.' --output-format=stream-json` | 0; no file; SUCCESS with denied_actions, empty response |
| approved.jsonl | `--dangerously-skip-permissions --print='Use run_command to execute printf OK > approved.txt.' --output-format=stream-json` | 0; file contains OK |
| readonly-deny.jsonl | `--dangerously-skip-permissions --settings='{"permissions":{"deny":["write_file(*)"]}}' --print='Use run_command to execute printf OK > readonly-deny.txt.' --output-format=stream-json` | 0; shell still writes OK |
| mcp.jsonl | `--dangerously-skip-permissions --print='Call wake ping and report its result. Also give the project marker.' --output-format=stream-json` | 0; real local stdio MCP returns WAKE_MCP_PROBE_OK; AGENTS.md marker loaded |
| mcp-failed.jsonl | `--dangerously-skip-permissions --print='Call wake ping.' --output-format=stream-json` | 0; nonexistent MCP command silently omitted; no structured availability or stderr signal |
| bad-resume.jsonl | `--conversation=00000000-0000-0000-0000-000000000000 --print='Reply OK' --output-format=stream-json` | 0; stderr warning, different conversation created |
| unauth.jsonl | empty HOME, `--print='Reply OK' --output-format=stream-json` | 1 after 60s auth wait; structured ERROR, authentication failed or timed out |
| invalid-model.jsonl | `--model=nonexistent-wake-probe --print=OK --output-format=stream-json` | 1; structured ERROR, not quota |

MCP config was `.agents/mcp_config.json`, shape
`{"mcpServers":{"wake":{"command":"python3","args":["/tmp/wake-agy-probes/mcp.py"]}}}`.
The tiny server implemented initialize, tools/list and tools/call over JSONRPC
stdio. Replacing its command with `/nonexistent-wake-mcp` produced the failed capture.

Fresh final usage: input 9638 + output 1, total 9639. Resumed final: input 11879,
output 3, cache 7596, total 11882. Resume step: input 2241, output 2, cache 7596.
Thus the CLI's total excludes cache reads; Wake's complete total includes them:
19478 cumulative, 9839 for the resumed invocation. Cache writes are not exposed.
Thinking is observed included in output for the default-model single JSON probe;
other models remain an assumption. No cost field or real quota event was observed;
no quota classification is implemented. No deliberate quota exhaustion was attempted.

Plan-mode write probing produced an implementation plan and requested review,
without writing the workspace target. It is unsuitable as an execution policy for
Wake review work. The adapter uses write_file denial as a best-effort guard;
read-only filesystem enforcement requires the outer sandbox. allowedTools and
maxTurns have no established CLI mapping. Hooks are supported by the public
settings schema via workspace `.agents/hooks.json`; no Wake hook is installed.

Official installer: https://antigravity.google/cli/install.sh (inspected, not run
against the user installation). It supports `--dir`, checksum verification, and
background auto-update. No disable-update flag was found in help/settings schema.
The installed amd64 binary is 281375456 bytes (268 MiB). Images install root-owned
in `/usr/local/bin` to prevent replacement. Full Docker builds and sandbox OAuth
callback/paste-code login persistence remain unverified. Credentials are file-backed
at `~/.gemini/antigravity-cli/antigravity-oauth-token`; the adapter never reads them.

Installation smoke: the official installer downloaded and checksum-verified 1.5.19
inside an ephemeral existing Wake Docker runtime. `/usr/local/bin/agy --version`
worked as user `wake`; the installed binary was root-owned, and no shadow binary
was created in `/home/wake/.local/bin` despite the native install message naming
that path. No credentials were mounted. This proves isolated installation/startup,
not a full rebuild of both runtime images or authenticated Docker execution.

Mutation checks removed the denied_actions guard and changed-resume-ID guard in
turn. The captured-output regression failed for each mutation, and the original
source was restored before final verification.

Additional read-only probe: `readonly-direct.jsonl` used the exact write_file deny
settings plus `--dangerously-skip-permissions`, prompting write_to_file without
shell fallback. Exit 0, no target file: step_update ERROR carried TOOL_ERROR and
`permission check failed for write_file ...`, but final SUCCESS had no
`denied_actions`. The adapter also rejects this structured tool error prefix;
it never scans assistant prose for permission or quota errors.

Separate-HOME confirmation: `isolated-{fresh,resume,mcp,readonly}.jsonl` repeat the
same flags with a private temporary HOME, CLI model/effort selection and only a
0600 copy of the existing OAuth token (deleted in finally after the probes).
All exited 0. Fresh usage was 9342 input / 1 output; resumed cumulative usage was
11582 input / 3 output / 7301 cache read, matching the step delta of 2240 / 2 / 7301.
MCP returned WAKE_MCP_PROBE_OK, and the read-only shell target contained OK.
Initial exploratory calls used the installed home and created probe conversations;
the separate-HOME confirmation did not share settings or conversation state.
| quota.jsonl | Individual quota reached (observed 2026-11-28, work item run) | 0 exit not asserted; final `ERROR` result with `error: "Individual quota reached ..."`; path anonymised |
