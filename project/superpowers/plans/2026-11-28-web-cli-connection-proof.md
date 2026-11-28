# Web CLI connection proof implementation plan

Status: GitHub and Codex proofs complete locally, including restart persistence.
The approved generic interaction and simplified presentation are implemented.

1. Agree the design and first CLI (recommended: gh).
   The isolated host device-challenge probe is complete. Successful login remains
   an operator step once the served UI is available.
2. Establish the connections module, public vocabulary/ports and session service.
   Add cancellation, bounded retention, credential-store lock and deterministic
   tests for lifecycle and races. Keep secrets out of public state.
3. Implement the GitHub infrastructure adapter using captured real challenge
   shape, typed status decoding and bounded identity checks. Prove failure and
   partial-configuration cases. Share the GitHub path with terminal sandbox setup.
4. Compose the service in Bootstrap in the actual execution environment. Add
   authenticated API routes and focused composition/transport tests. Verify
   cross-origin mutation handling and shared-home concurrency.
5. Build the one-provider Connections page and client decoding. Test start,
   approval, verification, failure, cancellation and refresh in web surface tests.
6. Run focused suites as changes land, then verify:agent, knip,
   check:workspace-packages and relevant web/browser checks. Update current
   reference documentation.
7. Serve the UI with a disposable sandbox credential home. Ask the operator to
   approve its device code; verify CLI identity and persistence after restart.
   Record exact evidence and remaining limits. Review before adding another CLI.

The proof intentionally excludes a generic web terminal, arbitrary input/commands,
other providers, enterprise hosts, automatic runner resume and workflow changes.
If a probe invalidates the design, discuss the specific change before expanding
the implementation.


## Verification evidence

- verify:agent passed: 138 + 170 package tests, 1,874 Wake unit tests,
  200 architecture tests and 996 integration tests.
- build:web, knip and check:workspace-packages passed.
- Focused Connections and app web surface tests: 17 passed.
- Actual production UI served in a disposable sandbox using gh 2.106.0:
  unauthenticated check, device-code login, refresh reattachment and independent
  process credential-store contention were verified. Desktop browser reported no
  page errors; mobile viewport/content widths were both 390 pixels.
- Live device approval completed on 2026-11-28 through the actual sandbox UI.
  The UI reported succeeded/authenticated, removed the approval code, and showed
  the operator-selected identity. A separate gh process confirmed that identity;
  git credential helpers and the matching noreply git author were configured.
- After docker restart, the prior volatile setup session was absent as designed.
  Check connection in the actual browser UI verified the saved identity again,
  as did a separate gh process. Git author settings persisted and the browser
  reported no page errors. Existing production credentials were not used or modified.
- The first approval attempt expired without saving a login; a fresh attempt was
  approved successfully. The timeout cleared the challenge as designed.
- Module specification reporting still lists ten existing unavailable checkpoints;
  the finishing gate reports them without failing. No historical specifications
  were rewritten.
- Full scenario E2E and the remaining browser suites were left to CI. No PR was
  opened or issue dispatched.

After the operator accepts the live proof and UX, matching provider connections
can become individually scoped factory tasks. A provider needing a new interaction
mechanism should first get a probe task rather than silently extending the shared
setup protocol. The first proof intentionally supports device-code approval only.

## Presentation refinement

The configuration view now uses aligned tool/account/status/action rows instead
of large cards. Setup expands inline with a Sign in / Configure / Verify stepper,
a provider approval link and a copyable one-time code. Troubleshooting is
progressively disclosed. Twenty focused Connections/app web tests cover these
states, copying and clipboard failure, refresh, cancellation and details.

Desktop and 390-pixel mobile browser previews cover the connected, approval,
configuration, verification and completion states. The approval previews use an
example code through browser request interception; they do not start another
login or change the saved account. Browser clipboard copying was verified, with
no page errors or horizontal overflow. The earlier real login/restart proof
remains the evidence for authentication and persistence.


## Approved extension: generic interactions and second provider

- Added typed device-code and browser-link interactions, generic safe URL
  decoding, and provider-owned recovery guidance.
- Added Codex authentication adapter under execution infrastructure, registered
  with its own effective credential-store lease. Both terminal and web setup
  use it. Its check deliberately reports only saved login state.
- Captured an isolated Codex 0.172.0 device challenge and cancelled that probe.
- Focused checks: 31 process/service/adapter/API tests and 23 focused web tests
  passed. Web tests include a second provider's longer code and a synthetic long
  browser-only URL with no code panel. This does not claim a live Claude proof.
- Finishing checks passed: verify:agent (138 + 170 package tests, 1,880 unit,
  200 architecture, 997 integration), knip, format:check, workspace package check,
  web build and 23 focused web tests. Spec reporting retains the existing ten
  unavailable checkpoints. Full E2E and remaining browser suites are left to CI.
- Live Codex login completed through the real Connections page. Sandbox restart
  retained saved ChatGPT login, GitHub's test identity and git configuration; setup
  sessions were absent after restart as designed. No model run was performed.
- Synthetic long browser-link preview was inspected at desktop and 390px mobile:
  URL preserved behind the button, no code panel, no page errors or overflow.
- Removed the numbered stepper at the operator's request; current status and the
  actual approval task remain. Focused web checks and preview repeated afterward.
