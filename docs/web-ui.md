# Web UI

Wake's web UI gives operators a view of work, runs, workflows, and system health.
The screenshots below use example data.
Start it with `wake ui`, then open the address it prints. To sign in, run
`wake ui token` and use the temporary pairing link or code. See
[getting started](getting-started.md) for setup and [public UI access](public-ui-access.md)
if you need to reach it from another device.

The sidebar links to the main screens and groups work items by status. Search
for a work item by title or resource ID, sort the list, and select an item to
open its details. The header also provides dispatch controls.

## Board

The Board is the default view. It groups work items by their current condition,
with columns for Ready, Active, Needs input, Error, and Finished. Cards
summarize work and provide a route into its details.

Workflow display status matches GitHub status labels. A workflow waiting on a
failed signal appears in Error with a failed badge; a blocked signal appears in
Needs input with a blocked badge. Cards and work detail show the existing safe
block reason for failed waits when available. Provider outcome data is not
exposed. The API supplies this derived state as `displayStatus`, preserving the
workflow’s durable `status`. Retry is available only when Orchestration marks
the failed stage eligible; approval and in-flight delivery waits do not offer it.

A work item whose workflow is waiting on delegated child work items is shown
as Active with a "waiting on children: N/M finished" badge rather than as
needing input. Its own delegating run outcome is not shown while it waits,
because Wake holds that outcome until the children settle. It moves to Needs
input only when a child is blocked (shown as a "child blocked" badge) or the
parent has escalated a question about its children to a human. Once the
children's results are joined, the card goes back to the normal conditions.

Superseded workflows appear in Finished with a "superseded" badge. Reserved
delegated children remain in Ready with a queued badge listing their declared
prerequisite assignments and outputs. When prerequisites are blocked, the badge
tooltip shows the journal reason; the list does not claim which input is unmet.
The board API adds optional `superseded` and `prerequisiteWait` fields without
changing the five condition values.

Freezing a work item pauses its delegated children and their descendants too.
A frozen item shows a "frozen" badge. Delegated work that is paused only
because a parent or ancestor is frozen shows "parent frozen" or "ancestor
frozen".

![Board with ready, active, needs-input, and finished work, including runs in progress](web-ui-screenshots/01-board.png)

## Work items

The Work items page lists work across the system. Open an item to inspect its
status, workflow, activity, and linked resources such as issues and pull requests.
The detail page brings related information together in tabs:

- **Overview** shows the current workflow, activity timeline, resources, and
  available actions. It also explains when a merge is waiting for human action.
- **Runs** lists activity attempts for the item and links to run details.
- **Artifacts** lists accepted outputs from workflow stages. Markdown files can
  be viewed in the browser; files can also be downloaded.
- **Events** shows the item's recorded events.
- **Transcripts** shows captured agent conversations.
- **Conversation** shows the work item's discussion across its sources. When
  messaging is enabled, an operator can send a message or, for eligible blocked
  agent work, continue with instructions.

Available actions depend on the work item's state and configured workflow.

![Work item overview showing its tabs, the workflow diagram with the current stage, activity timeline, and linked resources](web-ui-screenshots/02-work-item-detail.png)

## Runs

Runs lists activity attempts across work items. Open a run to inspect its status,
runner, timing, outcome, transcript, and any operator instructions captured for
that run. This is useful when investigating what an agent did or why an attempt
stopped.

## Triggers

Triggers shows configured automatic entry points, their workflows, status, next
scheduled time where applicable, and recent invocations. Open a trigger to see
pending requests, skipped occurrences and reasons, invocation history, and links
to the work it started.

You can pause or resume automatic triggering and request **Run now**. Pausing a
trigger does not stop an invocation already in progress; a manual run can also
be requested while it is paused. A trigger with a configured shared context
scope also offers an editor for operator standing instructions, which apply to
triggers sharing that scope. Triggers themselves are configured in Wake's
configuration files; see [configuration](configuration.md) and
[workflows](workflows.md).

## Workflows

Workflows (`/workflows`, also the Workflows tab of System) lists configured
workflows grouped as **Root workflows** and **Child workflows**, with role tags.
Open one (`/workflows/<name>`) for four tabs:

- **Overview**: entry stage, stage count, linked child workflows, warning count,
  configuration warnings and the workflow diagram. The visualisation is unchanged.
- **Stages**: stage activities, runner pools, workspace modes and routes.
- **Started by**: selectors, triggers and parent workflows with links.
- **Instances**: recent work items and their status.

## Events

Events provides a system-wide view of the durable event history. Use it to
inspect what Wake recorded as work, runs, and other activity progressed. For the
events belonging to one item, use the Events tab on that work item.

## Analytics

Analytics helps you understand activity over time. **Reports** offers selectable
time windows and reports for run outcomes, token and cost usage, and run
duration. Summary tiles and bucket tables provide detail behind the charts.
**System activity** shows today's activity counters. See the
[Analytics API reference](analytics-api.md) for metric and window definitions.

## Configuration

Configuration lets you inspect the loaded configuration, available commands,
webhooks, and workflow diagrams. Use the workflow diagrams to see configured
stages and routes. To change configuration, edit the Wake home files as described
in the [configuration reference](configuration.md).

## Health

Health brings together system checks, adapter health, runner availability, and
maintenance recovery. Use it to investigate provider or runner problems and
inspect maintenance status. Available recovery actions depend on the condition.

For development preview instructions, see [Developing Wake](development.md#development-preview-with-a-remote-api).

## Connections

Connections is a tab of the Config page (`/configuration?tab=connections`; the old
`/connections` path redirects there) and has no sidebar link of its own.

Connections are presented as cards showing the tool, execution environment,
verified account and connection status at the top right. Connect is a visible
primary action; troubleshooting details expand on demand. Usage meters sit flat
inside the card. Active setup appears inside the card with its current status, a Cancel action,
a sign-in link and, for device-code flows, a copyable one-time code. Browser-link
flows show the sign-in action without a code panel. Long URLs stay behind the
button rather than filling the configuration screen.
Clipboard failures give a manual-copy instruction. Operational details and
troubleshooting guidance stay in expandable sections.

The Connections page supports GitHub CLI on github.com, Claude Code, Codex CLI, Cursor CLI,
GitHub Copilot CLI and Antigravity CLI. For GitHub,
check the connection to verify the effective account, or choose Connect/Reconnect to start
a device login. Open the displayed GitHub approval link in your browser and enter
the code; approval does not require a terminal or a callback to the Wake server.
Wake then configures git credentials and the git author and verifies the identity.
Repository-specific permissions and separately configured integration tokens are
not established by a successful CLI login. GitHub integrations that loaded a token
at startup may need a Wake restart to use newly saved credentials.

Codex uses `codex login --device-auth` in the same setup lifecycle. Its connection
check uses `codex login status`: success establishes saved authentication, not
online account identity, subscription or model access. No account name is inferred
from credential files. Codex setup does not alter git configuration. Browser setup
is disabled when an API key or access token is configured in the environment to
avoid mixing authentication methods. Device-code login may need to be enabled in
the account's security settings.

Claude Code (`claude auth login --claudeai`, status via `claude auth status`) and
Antigravity (`agy`, status via `agy models`) use the **paste-code** interaction: open
the sign-in page, approve, copy the authorization code the page shows and paste it into
the masked field. Wake relays it once to the CLI's stdin, removes the prompt and never
stores or returns it. A wrong or expired code fails the setup; start again. Antigravity
only waits about a minute for the code and needs a pseudo-terminal, so it runs under
util-linux `script` with a fixed command; `agy models` verifies the sign-in without a
model run. Claude and Antigravity report no subscription, quota or model access.

Cursor (`cursor agent login` / `cursor agent status`) uses a browser link only: approve
on cursor.com and Wake finishes by itself. Status reports the signed-in email.
Copilot (`copilot login --device-code`) uses a device code at github.com/login/device.
It has no status command, so Wake reads the user name from its saved login record in
`COPILOT_HOME` (default `~/.copilot`) and does not verify the subscription. Copilot
refuses to save a token without a system keychain; in the keychain-less sandbox Connect
therefore sets `storeTokenPlaintext` in the Copilot `settings.json` first (disclosed in
the row), so the token is a mode-0600 file like the other CLI credentials. A GitHub
token in the environment disables Copilot setup.

The shared interaction contract supports a device code plus HTTPS approval URL, an
HTTPS sign-in URL alone, or an HTTPS URL plus a pasted code (`code-input`, at most 1024
printable non-space characters, accepted once while the session awaits approval). Each
adapter validates its own provider destination and parses its CLI output. Only these
typed interactions reach the browser, which never parses terminal output or exposes a
terminal.

Setup runs in the UI process's execution environment and credential home. Normal
sandbox delegation therefore stores credentials in the sandbox's persistent home;
explicit --no-sandbox uses the current runtime home. An environment token takes
precedence over saved credentials, so browser login is disabled when one controls
authentication. Update that token in the execution environment instead.

Refreshing or leaving the page does not cancel setup. Reopening Connections
reattaches to the current session. Cancel explicitly stops the login process;
credentials already written by the CLI are not revoked. Sessions time out after
ten minutes and completed sessions are retained in server memory for up to one
hour (at most 100 sessions). Approval challenges, including sign-in URLs, are
removed when setup settles.
Server restarts lose setup sessions: check the connection before retrying. Runner
resumption is a separate operator action.

### Provider usage

Each connection row also shows live usage for the CLI where the provider exposes
it. Windows, and balances with a known limit, are drawn as bars (green, amber from
75 percent, red from 90) with a reset countdown and time beneath; everything else is
shown as plain label/value rows. The data is percent used and reset time per window
(Claude session, weekly and per-model weekly; Codex windows, with the length taken
from the response), spend balances (Cursor plan usage in USD, Codex credits) and
detail rows (Copilot plan and quota reset date). The data comes from `GET /api/v1/runners/usage`; `POST
/api/v1/runners/usage/commands/refresh` forces a re-read.

Usage readers are unofficial, may change or disappear, and read the saved login
from the same credential home as setup. They never refresh tokens. When no reading
exists the row says why instead of showing zero: not connected, login expired
(reconnect), login rejected (reconnect), provider rate-limiting (with the retry
time), or not available (unsupported tool, an environment API key, Antigravity, or
an unrecognised response). The Claude, Codex, Cursor and Copilot readers are
**unverified against a live login**: credential layouts and response shapes come from
fixtures and prior art, and a human should probe each provider as a follow-up. They
fail closed, so any HTTP error, auth failure or unexpected shape shows "not available"
for that tool only. A forced refresh within 30 seconds of the last reading is answered
from that reading. Usage is shown beside each connection under Configuration only; the Health "Runner availability" tab does not show it. A
window above 100 percent is shown as full. Readings are cached in memory for ten
minutes, except that local-file outcomes (not connected, expired, not available)
are never cached and a rejected login is cached for one minute, so a reconnect
shows immediately. A 429
backs off per credential (keyed by a hash) for `Retry-After`, or 15 minutes, and
forced refresh respects it. Readings are never written to the event journal and
existing quota-pause behaviour is unchanged.

Web and terminal setup serialize mutation using .wake-setup.lock in the effective
credential directory: GitHub uses GH_CONFIG_DIR, or XDG_CONFIG_HOME/gh, or
~/.config/gh; Codex uses CODEX_HOME or ~/.codex; Claude uses CLAUDE_CONFIG_DIR or ~/.claude; Cursor
uses XDG_CONFIG_HOME/cursor or ~/.config/cursor; Copilot uses COPILOT_HOME or ~/.copilot;
Antigravity uses ~/.gemini/antigravity-cli. Different credential stores can be
set up independently; sessions sharing a store serialize.
A lock is never stolen merely because it is old. After an unclean termination,
stop any surviving login process and confirm no setup is running before removing
a stale lock. Another live setup must finish or be cancelled before retrying.
Credentials and raw CLI output are not exposed through the session API.

## Shared presentation

Lists and details use compact headers with static descriptions. On tabbed pages,
the page title and back link appear only on the first tab; other tabs introduce
their content with section headings. Conversation keeps the space for messages.
Short configured lists use cards, with status at the top right and secondary
actions in an overflow menu. On phones the menu opens a bottom sheet. Long run
lists use compact rows on phones; Work items reuse the board card. Desktop keeps
the operational tables. JSON is syntax-coloured, does not wrap, scrolls
horizontally and grows to its full height.

Trigger details separate Overview, Invocations and Instructions. Instructions
have a visible Edit action and Save/Cancel controls when editing. Connections
use cards with flat usage meters, visible Connect actions and expandable details.

For UI implementation and the development component gallery, see the
[design guide](../src/surfaces/web/DESIGN.md).
