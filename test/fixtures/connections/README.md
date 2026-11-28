# GitHub CLI connection fixture

`gh.mjs` is a permanent zero-token CLI fake for composed setup tests. It runs as
a real child process under the configured runtime environment. Approval requires
an explicit `approve` file in its isolated `GH_CONFIG_DIR`; it then saves a
fixture identity marker for another process or service to inspect. Real git runs
with an isolated `GIT_CONFIG_GLOBAL`.

The split device-challenge text follows actual captures from host gh 2.100.0 and
sandbox gh 2.106.0 on 2026-11-28. Device codes are replaced with `ABCD-1234`.
No real token, credential file or account data is included.

Focused checks:

```sh
npx vitest run --config vitest.unit.config.ts test/unit/connections test/unit/integrations/connection-setup.test.ts
npx vitest run --config vitest.integration.config.ts test/integration/surfaces/connections.test.ts
npm run test:web -- connections.test.tsx
```

For live validation, serve the built UI in a disposable Wake sandbox with a
fresh persistent home, no token environment variables, no enabled integrations
or triggers, and operator authentication enabled. Use Connections to check the
initial state, connect, and reload while approval is pending. Have the operator
approve the device code in their browser. Verify the final identity with a
separate CLI process, then restart the sandbox and check again from the UI.
Never point this experiment at the operator's production credential home.


## Second provider: Codex

`codex.mjs` is a permanent zero-token process fixture with an isolated `CODEX_HOME`.
It emits the device challenge shape captured from sandbox `codex-cli 0.172.0` on
2026-11-28, with an example code replacing the live value. ANSI colouring, stderr
output and the 4+5 character code are intentional. Approval is an explicit fixture
marker. `login status` distinguishes saved ChatGPT login from missing login; it is
not an online identity or entitlement verification.

The live probe used a disposable sandbox home, never the host Codex credentials.
Browser-link presentation tests use a synthetic long OAuth URL; they do not prove
Claude's authentication protocol or callbacks.

The second live web login was approved by the operator. The CLI reported saved
ChatGPT login and the real UI confirmed it again after sandbox restart. GitHub's
test identity remained intact. This proves login persistence, not model access.

## Remaining CLIs

`claude.mjs`, `copilot.mjs`, `cursor.mjs` and `agy.mjs` are zero-token process fixtures with isolated
credential directories, shaped after sandbox captures of claude 2.1.332, copilot 1.0.117, agent
2026.11.22 and agy 1.5.19 (placeholder codes and URLs). Claude and Antigravity read a pasted code
from stdin and compare it with an `expected-code` file; Copilot and Cursor approve via an `approve`
file. The agy fixture runs under the real `script` wrapper. Live approvals for all four were done by
the operator in the disposable sandbox; these fixtures prove wiring, not provider behaviour.
