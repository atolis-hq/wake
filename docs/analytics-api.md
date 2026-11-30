# Analytics API

Analytics reports aggregate persisted read models on request. Requests never read
the event journal or catch models up. Background projection processors maintain
run, workflow, resource, creation/completion and delivery provenance facts; explicit
projection rebuilds remain journal based. The existing `/api/v1/observability/metrics?days=1` endpoint
continues to provide today's system counters from `operator-analytics`; its
existing `days` parameter and response are unchanged.

All routes require the same operator authentication as other API reads.

| Request | Response `data` |
| --- | --- |
| `GET /api/v1/observability/reports` | Registered report descriptors (`id`, `title`). |
| `GET /api/v1/observability/reports?window=1d&report=run-outcomes-over-time` | Selected report, window, series, totals and buckets. |
| `GET /api/v1/observability/summary?window=1d` | Window and summary metrics. |

Responses include `meta.asOf` and `meta.position` from maintained projection
facts. These describe the last observed background position, not a request-time
journal head check. Newly appended events appear after background maintenance.
A model's checkpoint is the journal position its records are complete through, and
`meta.position` is the lowest such position among the models the query uses (so it is
never ahead of the data). A model that trails the newest known position by up to 1,000
events (routine appends between background passes) is served as it stands. A model that
has no checkpoint, or trails by more than that (a backfill or rebuild, which checkpoint
after every 100-event batch), makes queries return HTTP 503 `analytics-not-ready` with
`retryable: true` instead of partial counts. This is scoped to the models the selected
query needs, so a rebuild of completion facts leaves run reports usable. On a home with
fewer than 1,000 events a partly built model can be served; its `meta.position` then shows
how far it is complete.
After upgrading, the work-creation, workflow-completion and delivery fact models start empty;
summary, throughput and delivery-activity return 503 until background maintenance has
backfilled them (a long-running host does this; a standalone `wake ui` depends on one).
Requests never repair missing models. Restart restores persisted models
and checkpoints without analytics replay.
Window identifiers are `1d`, `3d`, `5d`, and `7d`. Unknown report/window ids,
unknown parameters, and repeated parameters return the established HTTP 422
`invalid-query` problem with `violations`. Query requests require a window;
report requests also require a registered report id. A request with no report
query parameters returns the catalogue.

The 1d and 3d windows roll back 24 and 72 hours from request time. Buckets align
to UTC hours and UTC 6-hour boundaries respectively, including partial boundary
buckets. The 5d and 7d windows contain the preceding five or seven complete UTC
days and exclude the current day. All cohorts use `[from, to)` boundaries.
Buckets include `from`, `to`, and series-keyed `values`, including zero counts.
The window has `id`, `from`, `to`, and `bucketMs`.

Run outcomes use each run's start time (including preparation) for cohort and
bucket membership and the latest known Run view for its outcome. Activity
`done`, `blocked`, and `waiting` map to completed, blocked, and awaiting approval.
Execution failures and Activity `failed` or `rejected` map to failed. Active,
cancelled, ambiguous, and unrecognized outcomes map to other. Overall `totals`
use the same population and mapping as the buckets. Series descriptors provide
labels, so callers do not need a separate outcome label catalogue.

Run identity is the run stream ID. Lifecycle updates (including preparation,
runner results, terminal updates and recovery/operator resolutions) fold into
one latest Run record. Distinct retry-attempt Run records count separately even
for the same activation; attempt numbers do not deduplicate them.

The chart legend labels outcome totals as “Selected window totals”. Their sum
equals the summary Runs count and the sum of all stacked bucket values for the
same window and journal facts. “Peak bucket” is the maximum sum of series values
within any single UTC bucket, rather than the window total. For example, outcome
totals of 177 + 10 + 49 + 47 + 5 give 288 runs, while the busiest bucket may contain
91 runs. Expand “Bucket values” to reconcile the outcomes and buckets. Independent
requests can observe different latest facts if runs change between scans.

Summary fields are `runs`, `completed`, `blockedOrAwaitingApproval`, `failed`,
`totalTokens`, `totalCostUsd`, `medianRunDurationMs`, `workItemsDone`, and
`medianEndToEndDurationMs`. Run metrics use the start cohort. Known token fields
(input, output, cache read and cache write) and USD costs are summed; missing
usage contributes zero and partial usage contributes its available fields.
Run durations include preparation through terminal finish; active runs and
invalid/missing durations are excluded from the median. Counts and sums are
zero when empty; empty medians are `null`.

Summary also reports `acceptedChildResults` and `correctiveActivations` (see
`delivery-activity` below).

Work items done count the first completion of an associated primary workflow
per work item in the window, regardless of work creation time. Child workflow
completion does not finish a work item, and the primary completion of a
registered delegated child WorkItem is a child result, not a delivered root, so
it is excluded. End-to-end durations run from work
creation to that first completion; missing or invalid durations are excluded.

Summary and report requests are independent. Disconnecting cancels their scan;
scans read bounded batches and yield to other API and control-plane work.
Reports implement the shared `ReportDefinition` contract in their data-owning
module and are registered in Bootstrap's `analytics-reports.ts`. A report
registration supplies its descriptor and live query; the web view renders its
returned series and buckets or dimension rows.

`run-breakdowns-by-dimension` returns `report`, `window`, `total`, and
`dimensions`. Each dimension has an `id`, `title`, and `rows` containing
`value`, `count`, and `share` (a fraction of `total`), plus `tokens`,
`costUsd`, and `durationMs` totals and independent `tokenRuns`, `costRuns`, and
`durationRuns` contributing counts. Finite reported usage and valid nonnegative
finished-run durations contribute; explicit zeros count, missing values do not.
Tokens and cost reconcile to summary totals; duration uses the valid-duration
cohort (the summary reports its median). Averages divide totals by contributing
counts; zero contributors render as “n/a”. A table-wide Totals / Average per run
control defaults to Totals and switches without refetching or reordering rows. The six dimensions are
`run-action` (run activity), `run-stage`, `run-runner` (runner name), `run-model` (runner model), `run-repository`, and `run-runner-pool`
(recorded runner pool). Counts aggregate the entire selected window using the same start
cohort and latest Run facts as the summary Runs tile. Missing values appear as
`unknown`; recorded values remain distinct. Rows sort by descending count,
then alphabetically by value. Empty windows return zero total and empty rows.
Repository identity follows the run’s workflow instance to its work item and active
resource correlations. Repository resources use their canonical external key; GitHub
Issue and PullRequest resources use the typed owner/repository component of their
external key, including existing intake facts. Candidates are selected in Repository,
PullRequest, Issue order, then by ascending resource ID within a kind. A missing
correlation or an invalid selected key yields `unknown`; each run counts once.
No analytics projection or additional persisted run data is required.
The Reports tab offers a dimension selector and displays count and percentage
share, with asynchronous loading, retry on failure, and an empty state.

`token-and-cost-usage` returns a time series with `total-tokens` and
`total-cost-usd` measures, labelled with `tokens` and `USD` units.
It uses the same run start cohort, usage parser, and window buckets as the
summary tiles. Missing usage contributes zero; partial usage contributes its
available counters and reported cost. Empty windows return zero totals and
zero-valued buckets. No token category splits or dimensional groupings are
included. The web view plots each measure separately because their units differ.

`work-item-throughput` returns completion series and buckets with the
`work-items-done` measure (unit `work items`), reconciling with the Work items
done tile. Cohort membership uses the first primary workflow completion in
journal order, with the same half-open window and UTC bucket boundaries.
Duplicate and child completions do not count. It also returns `durationRows`,
ordered by completion time descending, then work ID for ties. Rows contain
`id`, `title` (the recorded creation objective), `createdAt`, `completedAt`, and
`durationMs`. Missing or invalid creation times and completion before creation
exclude duration rows only; `excludedDurationCount` states how many qualifying
completions have no valid duration. Invalid completion times cannot belong to
a window. Empty windows return zero totals, zero buckets and no duration rows.
The Reports view explains exclusions and retains counts when all durations are
excluded, with independent asynchronous loading, error/retry and empty states.
Malformed persisted events (including non-ISO timestamps) are rejected by the
owning event decoder and use the report error state rather than being silently
ignored. Duration exclusions apply to decoded facts with missing creation or
inconsistent time ordering.

`delivery-activity` returns a time series with three separate measures that must
not be summed: `root-deliveries` (first primary completion of each non-delegated
WorkItem, reconciling with Work items done), `accepted-child-results` (one per
cohort and child durable result selection, at its first selection time; replays
and refreshed selections are not recounted), and `corrective-activations`.
A corrective activation is an activation that actually started a Run and carries
explicit durable correction provenance: any activation of a child reserved with
`replaces` (a replacement child), or the producing activation of a recorded
delivery maintenance. It is counted once per activation however many Run attempts
it has, and belongs to the window and UTC bucket of its earliest recorded Run
start. QA activations, stage names, prose and descriptive links are never treated
as correction, so repair categories without such provenance are not counted.
Accepting refreshed or replacement evidence never increments `root-deliveries`.
Individual Run attempts, durations and usage stay in the per-Run reports.

The `run-duration` report shows run duration by Action and Stage and over the
selected window's buckets, using run start time for cohort and bucket membership.
Median is primary and arithmetic average is secondary, both in milliseconds in
the API and seconds in the UI, alongside qualifying-run counts. Unfinished runs
and runs without valid, nonnegative start/finish durations are excluded; zero
durations qualify. Missing dimensions use `unknown`. Empty statistics are null
("No data" in the UI), and empty buckets remain present. The overall median
matches the summary tile. Reports load asynchronously with loading, retry and
empty states, using maintained facts. The duration
response has `statistics`, `groups` (descriptors with value/statistics rows),
and `buckets` (from/to plus statistics); statistics contain `count`,
`medianMs`, and `averageMs`.

## Reproducing latency measurements

Run `npx tsx --tsconfig tsconfig.source.json scripts/benchmark-analytics.ts`.
The deterministic fixtures contain 1,000 recent work items/workflows/runs and
20,000 unrelated historical events (26,000 journal events), then add 4,000 old
work items/workflows/runs and increase unrelated history to 100,000 events
(130,000 journal events). Old records fall outside every report window.

Fixture setup bulk-writes valid authoritative JSONL and applies the production
projection definitions to persist final records and checkpoints. This avoids
measuring thousands of setup fsyncs; it is not a background-maintenance benchmark.
The integration tests separately exercise the production projection runtime,
incremental maintenance, partial rebuild readiness, and persisted restoration.

The baseline reproduces the former summary composition (a completion scan followed
by concurrent run and delivery scans) and the former outcomes report (one journal
scan computing every run product). Cold means a fresh adapter/store cache against
the same filesystem dataset, not a flushed operating-system page cache. Each cold
model query uses a new composition restored from persisted files without catch-up;
summary and report cold measurements use independent stores. Warm is the immediately
following identical request. The measurement excludes fixture generation, startup
journal-index recovery, and background maintenance, and reports request wall time.


## Workflow dashboard review preview

`GET /api/v1/observability/dashboards/workflows` is additive; the legacy reports
above retain their definitions. This preview implements W1 outcomes, W3 resource
trends and a representative W2 workflow/stage/activity table. It does not implement
Delivery, Usage, operational snapshots, additional attempts, comparisons or the
other W2 dimensions.

The query accepts `window=1d|7d|30d` (default `7d`), `to` (absolute UTC RFC 3339
instant ending in Z, default now), `resolution=auto|detailed` (default `auto`),
`workflow` (executing workflow name, omitted for all), `resource=tokens|usd|duration`
(default `duration`), and optional `panel=summary|outcomes|resources|stages`.
Unknown, repeated or malformed parameters return HTTP 422 `invalid-query` with
field `violations`. Readiness failure returns HTTP 503 `analytics-not-ready`.

Panels have independent requests, loading, cancellation and retry. Capture one
absolute `to` per tab refresh and share it across all panel query keys. Each
response has `{data,meta}`; `data.panel` discriminates `WorkflowDashboardPanelResponse`:

- `summary`: counts/rates plus the duration measurement; no buckets or stages.
- `outcomes`: count/rate buckets; no resource measurements or stage grouping.
- `resources`: token, Reported USD and duration measurement buckets; no outcomes.
- `stages`: rows scoped by executing workflow, stage and activity.

Each product includes resolved `window` bounds and `bucketMs`, selected `filters`,
and sorted available `workflows` from the unfiltered start cohort. Missing workflow
associations remain null in grouped rows. Omitting `panel` returns the full
`WorkflowDashboardResponse` for reconciliation. Public transport types are in
`src/surfaces/api/contracts/analytics-dashboard.ts`; browser-safe choice values
are in `transport-values.ts`.

Windows roll back 24, 168 and 720 hours and include today. Auto buckets are
1 hour / 6 hours / 1 day; detailed buckets are 15 minutes / 1 hour / 6 hours.
UTC-aligned first and last buckets are clipped to the window, labelled `partial`,
and every series has fewer than 200 buckets. Cohorts select preparation
`startedAt` in `[from,to)` with latest maintained outcomes/usage. This is a rolling
start cohort, not a historical outcome snapshot.

All eleven outcomes are returned, including zero counts: Done, Integrated,
Execution failed, Activity failed, Rejected, Blocked, Waiting, Active, Cancelled,
Ambiguous and Other. Execution status takes priority; succeeded transport uses
the explicit activity-outcome allowlist. Custom outcomes remain Other.
Evaluated = Done + Integrated + both failures + Rejected + Blocked + Waiting.
Failure rate = both failures / evaluated; Success = (Done + Integrated) / evaluated;
strict Done = Done / evaluated. Rejection rate uses Rejected divided by recognized
succeeded-transport outcomes (evaluated minus Execution failed). Rates are fractions
and null when their own denominator is zero. Excluded counts remain visible.

Measurements contain nullable `total`, `mean`, `median`, nearest-rank `p90`, and
independent contributing/eligible/missing/invalid/not-applicable counts. Missing,
null, nonnumeric, non-finite and negative observations are excluded; explicit zero
contributes. Empty sums are null, while genuine run counts are zero. Tokens sum
present valid retained normalized input/output/cache-read/cache-write counters;
category measurements and partial counts expose coverage. This is a reported
subtotal, not reconstructed billing or original provider-field presence. Known
non-agent executions without token/USD observations are not applicable for that
measure; unknown execution kinds remain eligible. Activity descriptors reflect
current registration, not a historical execution-kind snapshot. Reported USD uses
retained `costUsd` only. Duration is terminal `finishedAt - startedAt` in milliseconds,
including preparation; active runs are not applicable and bad/missing finishes are
excluded. Every stage row and resource bucket has independent denominators.

Bootstrap materializes execution and workflow namespaces once per shared snapshot.
An API-instance cache retains at most two extracted Run/workflow-view populations
for five seconds, keyed by normalized absolute `to`; it retains no event-array
wrappers and no durable aggregates. Failed materialization is evicted for retry.
A panel's cancellation releases its waiter and scan without cancelling shared
storage I/O. Storage `list` itself is neither paged nor cancellable; extraction
and query loops yield in-memory batches. No request reads the journal or catches
up producers/projections. Metadata/readiness use the execution, orchestration and
operator-analytics checkpoints only, preserving the existing bounded-lag policy.
Completion/delivery rebuilds do not block this preview. Cache expiry or a later
refresh can observe updated outcomes; metadata is background progress, not a
transactionally frozen historical snapshot.
