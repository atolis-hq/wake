# Web CLI connection proof implementation plan

Status: steps 1-6 complete locally; step 7 awaits operator device approval.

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
- Live approval, post-login identity, and persistence after sandbox restart remain
  pending. Existing credentials were not used or modified.
- Module specification reporting still lists ten existing unavailable checkpoints;
  the finishing gate reports them without failing. No historical specifications
  were rewritten.
- Full scenario E2E and the remaining browser suites were left to CI. No PR was
  opened or issue dispatched.

After the operator accepts the live proof and UX, matching provider connections
can become individually scoped factory tasks. A provider needing a new interaction
mechanism should first get a probe task rather than silently extending the shared
setup protocol. The first proof intentionally supports device-code approval only.
