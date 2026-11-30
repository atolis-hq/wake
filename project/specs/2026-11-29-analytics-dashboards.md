# Analytics dashboards

Date: 2026-11-29. Status: proposed build specification; not implemented.

The [metric review packet](2026-11-29-analytics-metric-review.md) records the
contract audit and proposed corrections for closure ordering and Integrated
outcomes. These draft corrections await the #1117 human review gate.

## 1. Outcome and release boundary

Help an operator answer, in order: Is work getting completed? Is execution
behaving consistently? Where are time, tokens and reported money going?
Support investigation within a workflow before comparing unlike workflows.
Work means the user-defined WorkItem, not a deployment or a production change.

Build three objective-based tabs: **Delivery**, **Workflow performance**, and
**Usage**. Delivery is the initial default. Keep System activity as a secondary
disclosure in Usage. Do not add a separate overview that repeats these panels.
Use aggregate dashboards; individual outstanding, failed or review items belong
on the operational pages. Tables in this specification group metrics, not work
queues. Chart data tables are available in disclosures for accessibility and
reconciliation.

The first release includes the panels in sections 4–6, the shared behavior in
section 3, and two small analytics-owned fact projections in section 8. It adds
no fields to operational WorkItem, workflow or Run projections and requires no
new event production. Full intervention attribution, historical waiting time,
funnels and richer drill-through are follow-ups, with explicit definitions and
tradeoffs in section 10. Do not put placeholder panels for these on the initial
dashboards.

## 2. Reconciliation with existing reports and earlier proposals

The baseline is the current [Analytics API](../../docs/analytics-api.md) and
[analytics screen](../../src/surfaces/web/src/features/observability/observability.tsx).
Preserve useful information while replacing the report picker with dashboards.

| Existing information or earlier proposal                                                           | Final disposition                                                                                                                                                        |
| -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Run count and outcome distribution over time                                                       | W1; retain all runs and distinguish failures, rejection, blocking and waiting.                                                                                           |
| Token and reported USD totals over time                                                            | U1; duration is another selectable resource measure.                                                                                                                     |
| Breakdown by action, stage, runner, model, repository and runner pool; totals and per-run averages | W2/U2; keep all six dimensions and add workflow, CLI and execution kind.                                                                                                 |
| Median run duration, mean, time buckets and action/stage groups                                    | W2/W3; retain median and mean, add p90 and contributing counts.                                                                                                          |
| Root work throughput and elapsed completion time                                                   | D1/D2; use configured work-concluding completion for the new main metrics. Retain the older primary-workflow-completion count as explicitly labelled historical context. |
| Accepted child results and corrective activations                                                  | **Restore in D4.** These are useful existing measures that had fallen out of the recent three-tab proposal.                                                              |
| System activity counters: events, work created, runs started today UTC                             | **Retain in Usage disclosure.** Technical activity is useful context, not delivery output.                                                                               |
| Existing bucket values and completion-duration exclusions                                          | Retain chart data tables and contributor/exclusion counts. Move individual completion records to future drill-through.                                                   |
| Burn-up showing incoming and completed work                                                        | D1; include opening outstanding work, cancellations and unverified closures.                                                                                             |
| Cost/tokens/run effort per completed root, trending within workflow                                | D3, promoted into the first release because it directly measures the cost of getting work completed.                                                                     |
| Run failure-rate and per-run resource trends                                                       | W1/W3.                                                                                                                                                                   |
| CLI/model workload spread and comparison on similar jobs                                           | U2/U3. Include scripted and deterministic work in appropriate execution metrics.                                                                                         |
| Current operational pressure and ageing unfinished work                                            | Restore as aggregate current-state strips/age bands in W0/D5; no queue embedded in analytics.                                                                            |
| Retry/additional-attempt signal                                                                    | W2, based on Run/activation identity; do not call it human intervention or complete rework.                                                                              |
| Unexpected human help, including extensions; planned approvals separate                            | Keep as the first instrumentation follow-up, not an unreliable first-release percentage.                                                                                 |
| Stage elapsed time, waiting versus execution, workflow funnel and first-pass completion            | Retain as defined follow-ups; run duration and rejection hotspots provide useful initial investigation.                                                                  |
| Custom/longer windows, period comparisons and configuration-change attribution                     | Defer; rolling 24 hours, seven days and 30 days provide the initial trend views.                                                                                         |

No useful existing aggregate is intentionally removed. Some labels and cohort
rules change for correctness; do not silently reinterpret the existing API.

## 3. Shared metric and interaction contract

### 3.1 Time, filtering and refresh

- Default to **Last 7 days**, meaning exactly 168 hours ending at refresh time.
  Offer Last 24 hours and Last 30 days (720 hours). Include today in every preset.
  All period cohorts use `[from, to)`; capture one absolute `to` per refresh for
  every panel in that dashboard. Do not use the old seven complete UTC days.
- Offer resolution **Auto** and **Detailed**. Auto buckets: 1 hour / 6 hours /
  1 day for the three presets. Detailed: 15 minutes / 1 hour / 6 hours. Align
  boundaries to UTC, clip first/last buckets to the window, and show partial
  boundary buckets in tooltips. This bounds each line to fewer than 200 points.
- Display times in the browser's time zone and include the zone in axis/table
  descriptions. State that buckets are UTC-aligned. Store/filter with absolute
  timestamps, so daylight-saving changes do not alter rolling durations.
- Share the time window between tabs. Provide a workflow selector. Delivery
  filters by the root's **delivery workflow**; the other tabs filter by each
  run's **execution workflow**. Label this distinction, because delegated work
  can execute a different workflow. Keep unassigned/unknown as explicit groups.
- Delivery workflow means the first primary workflow started for that root,
  chosen by journal position. This stable attribution avoids moving intake
  between workflows after a restart or later completion. Work with no primary
  workflow yet is Unassigned. Assigning it later can revise historical grouping;
  this is retrospective grouping, not a history of assignment changes.
- Delivery costs include all descendant workflows, even when their execution
  workflow differs. Operational workflow filters select the recorded executing
  workflow. Never apply both interpretations to the same population silently.
- Persist tab, window and workflow in URL query parameters. Persist resource
  unit, resolution and table dimension in browser storage per dashboard, using
  versioned keys. Explicit URL settings override saved preferences. Changing a
  unit changes compatible resource panels on that tab only; it cannot change
  throughput, elapsed completion time or percentage charts.
- Resource units are **Tokens**, **Reported USD**, and **Run effort** (summed run
  duration). Delivery defaults to Tokens; Workflow performance to Run effort;
  Usage to Tokens. On a per-run chart, label Run effort as **Run duration**.
  Keep USD, tokens and time on separate charts. The reviewed W1 exception combines
  outcome counts with a failure-rate line: counts use the left axis, rate uses a
  clearly labelled fixed 0–100% right axis. Do not generalize this exception to
  overlays of unrelated resource measures.
- Manual refresh and the existing observability refresh policy refresh the
  active tab. Cancel superseded requests; do not fetch/render every tab. Show
  refresh/freshness state without blanking usable previous results.
- Snapshots labelled **Now** use the latest maintained views in the response,
  not the selected period. The initial UI supports only windows ending now;
  historical end-date snapshots require a follow-up model.

### 3.2 Missing measurements, zeros and coverage

This is a requirement for every metric, table, tooltip and exported chart table:

1. A missing, `null`, non-finite or invalid measurement contributes **nothing**
   to a sum, average, percentile or distribution. Never substitute zero. An
   explicitly recorded valid zero contributes a value and a denominator member.
   Usage/time measurements must be nonnegative; invalid measurements are
   excluded and reported separately from missing measurements.
2. An empty measurement sum/mean/percentile is `null`, displayed **No data**.
   Counts of genuinely absent events/items are zero. An empty mean/rate bucket
   is a gap; a count bucket is zero; a cumulative count carries forward.
3. Every measurement returns its own `contributingCount`, eligible population,
   missing count, invalid count and not-applicable count. Means divide by
   contributing measurements, never all runs or deliveries. Show, for example,
   “USD reported for 18 of 30 eligible agent runs”. Duration and tokens can have
   different denominators in the same row. Counts still include unmeasured runs.
4. USD means provider-reported `costUsd`, not estimated billing, subscriptions,
   machine cost or a price-list reconstruction. Label partial totals **Reported
   USD**, with coverage. Do not rank an unmeasured provider as cheaper.
5. Read input, output, cache-read and cache-write tokens separately from the
   typed usage boundary. Preserve the runner adapters' normalized, non-overlap
   semantics. A run's **reported tokens** are the sum of present valid counters,
   provided at least one exists; expose counter-level coverage and partial
   reporting. This is a known subtotal, not a claim that absent categories are
   zero. Coverage refers to retained normalized counters, not original provider
   field presence: some runner adapters already normalize absent fields to
   recorded zeros. Query code cannot recover discarded telemetry. Compute
   per-category means with their own contributing counts. A run
   with at least one valid counter contributes to the reported-token subtotal;
   report invalid counters separately. If no counter is valid, classify the
   run's subtotal as invalid when any counter is invalid, otherwise missing.
6. USD/tokens are not applicable to a known non-agent execution with no such
   reported measurements. This does not make its duration or outcome missing.
   If a non-agent execution actually reports a supported usage measure, include
   it and disclose the population. An unknown execution kind is not assumed
   free or deterministic. Never invent a model for non-agent work.
7. A total over some measured runs remains useful if labelled reported/partial.
   Unit-cost comparisons need greater care: D3 averages use only deliveries
   complete for the selected measure, as defined below. Do not average a partial
   delivery subtotal alongside a fully measured delivery as equivalent units.

Use arithmetic mean for averages. Median uses the middle value, averaging the
two middle values for even sample sizes. p90 uses nearest rank `ceil(0.9*n)`.
All require at least one valid observation. Show `n` everywhere; flag `n < 20`
as a small sample for rates/tail statistics without inventing confidence or
significance. Show raw rate numerator/denominator in tooltips.

### 3.3 Identity, cohorts and outcome vocabulary

- One delivery is one top-level WorkItem reaching an explicitly configured
  work-concluding primary workflow completion. It is not each successful run,
  child workflow, accepted child result or delegated WorkItem. Count each root
  once, at its first qualifying conclusion by journal position. Its timestamp
  determines period/bucket membership. Require a valid creation-before-completion
  lifetime for duration metrics, not for the delivery count itself.
- A qualifying conclusion is `InstanceCompleted` with `concludesWork: true`,
  on a primary workflow associated with a non-delegated root. A prior root
  cancellation or deletion prevents delivery. A prior closure does not: Wake's
  delivered-merge path legitimately closes Work before recording its configured
  conclusion. The explicit conclusion is delivery proof; closure alone is not.
  Use journal position for event ordering and timestamp for chart membership;
  flag inconsistent timestamp ordering. Do not parse opaque causation IDs to
  invent a link between close and conclusion.
- A completion with no conclusion flag has **no recorded work-concluding
  completion**; it is not necessarily legacy or a failure. Current non-concluding
  routes also omit the flag. A closed root with no qualifying conclusion exits scope
  as **Closed, completion unverified**, separate from delivered and cancelled.
  Do not use today's workflow configuration, free-text close reason or sticky
  `blockReason` to reconstruct historical success. D2 retains the existing
  first-primary-completion measure as separately labelled historical context.
- Include delegated descendants' runs in root effort, but do not add them to
  root intake, outstanding work or deliveries. Resolve ancestry from the
  recorded delegation root, never from descriptive links or objective text.
- A run is identified by Run ID; attempts are distinct runs. The period run
  cohort is runs with preparation `startedAt` in the window, using the latest
  maintained outcome/usage. A run started before the window is not newly counted
  merely because it finishes within it. The newest buckets can change as runs
  finish; label them as developing cohorts.
- Run duration is `finishedAt - startedAt`, including preparation, only for a
  terminal run with valid nonnegative duration. Active runs have no completed
  duration. Execution-only time from `executionStartedAt` is not the default.
- Use the following mutually exclusive outcome categories, in this priority:
  **Execution failed** (`RunStatus.Failed`); **Active** (starting/started);
  **Cancelled**; **Ambiguous**; then, for succeeded transports, activity outcome
  **Done**, **Integrated**, **Activity failed**, **Rejected**, **Blocked**, **Waiting**; finally
  **Other/unknown**. Read typed `run.outcome`, which also exists for deterministic
  work; do not derive outcomes solely from agent telemetry.
- **Evaluated runs** are Done + Integrated + Execution failed + Activity failed +
  Rejected + Blocked + Waiting. **Failure rate** = (Execution failed + Activity failed) /
  evaluated runs. **Done rate** = Done / evaluated runs. These are separate
  signals, not complements. Waiting/rejection/blocking are not automatically
  operational failures. Show excluded active/cancelled/ambiguous/unknown counts.
- **Success rate** = (Done + Integrated) / evaluated runs. Keep the Done count
  and strict Done rate available; Integrated is a distinct successful activity
  result, not another delivered root. All panels use this one explicit outcome
  allowlist; retain raw outcome kind and keep unknown/custom kinds in Other
  until an explicit mapping is added. Do not reuse the legacy failure mapping.
- **Rejection rate** = Rejected / succeeded-transport runs with a recognized
  activity outcome, at a fixed workflow/stage/activity context. A correct review
  rejection may be desirable; do not label this a model quality score.
- Latest operational views are mutable read models. These are retrospective
  reports, not immutable historical snapshots of what the screen showed then.

### 3.4 Presentation and interaction

Use [Recharts](https://recharts.github.io/en-US/) for React/SVG line, bar and
composed charts. Its component model and existing chart types fit this scope;
the recommendation is integration convenience, not a claim about bundle size.
Use shared Wake components/tokens and follow the
[web design guide](../../src/surfaces/web/DESIGN.md). Install a compatible pinned
release during implementation and record the web bundle change. Do not add an
image-generation workflow or a general dashboard builder.

Keep charts clean and minimal: restrained colours, light and sparse axes/grid
lines, simple human labels, and generous space. Avoid technical-looking chart
chrome. Keep essential coverage visible, with detailed definitions and secondary
figures in tooltips, data tables or disclosures rather than dense chart captions.

Use direct-labelled lines or stable legends, consistent categories, zero-based
bar axes, linear/step lines without smoothing that invents observations, and
gaps for missing measures. Failure percentages have a fixed 0–100% scale. Use
horizontal bars for ranked dimensions; avoid pies, gauges, 3-D and mixed units.
Color is not the only identifier. Hover/focus tooltips, keyboard-usable controls,
legend toggles and a chart data table are sufficient initial interactivity.

For multi-workflow trends, default to an aggregate explicitly labelled **All
workflows — mixed work**. Allow up to four selected workflows instead of that
aggregate. Do not add these means together or display a cross-workflow winner.
Preserve unknown groups. For high-cardinality bars, show top eight plus Other,
with a complete sortable aggregate table; never discard the remaining totals.

On desktop use a readable two-column layout, with the main time-series panel
full width when needed. On mobile stack panels, shorten ticks and retain
accessible data tables; no hover-only information. Summary strips are compact,
with at most four primary metrics each. Put methodology and secondary statistics
in borderless disclosures rather than nested cards.

## 4. Delivery dashboard

Question: **Is work entering the system getting completed, how long does it
take, and how much effort does a completed unit require?**

Primary strip: Delivered roots; outstanding roots Now; median elapsed time to
completion (`n`); mean selected resource per measured delivery (`n/eligible`).
Do not put a partial lifetime cost into this last metric without its eligibility
rule. If coverage is absent, show No data and keep the other delivery metrics.

### D1. Work entering and getting completed

- **Metrics:** Let `B` be roots outstanding immediately before `from`. For time
  `t`, `inScope(t) = B + rootsCreated[from,t] - nonDeliveryExits[from,t]`;
  `completed(t) = qualifyingDeliveries[from,t]`. Outstanding is the gap between
  the two lines. A non-delivery exit is the first closure without verified
  completion, cancellation or deletion of a still-outstanding root. Exiting an
  already delivered/withdrawn root does not subtract again. Root creation,
  conclusion and exit ordering is deterministic by journal position.
  Resolve each root's disposition from facts available before the query's `to`
  before constructing buckets: a closure followed by a qualifying explicit
  conclusion is one delivery at conclusion time, not an unverified exit followed
  by intake. Ignore that closure as a scope exit throughout this retrospective
  series. If closure preceded `from` but conclusion is in the window, the root
  contributes to opening outstanding in this reporting cohort. This preserves
  the gap identity without inventing arrivals or dropping verified deliveries.
  Newly recorded proof can revise earlier buckets/opening balances; this chart
  is not a historical snapshot of operational Open state.
- **Cohort/source:** All root lifecycles, including pre-window creation and
  conclusion facts to calculate `B`; use A1/A2 in section 8. Apply delivery
  workflow attribution consistently to the opening balance, intake and exits.
  No creation-date cutoff when calculating opening outstanding work.
- **Visualization:** Two cumulative step lines, Work in scope and Completed in
  window, optionally shading the gap. Completed starts at zero; Work in scope
  starts at `B`. Tooltip: opening outstanding, new roots, deliveries, cancelled/
  deleted exits, unverified closures, outstanding at bucket end. Display total
  intake and both exit categories as context. A scope drop is an exit, not work
  completed. Do not describe this as a fixed-scope forecast or subtract gaps
  to infer an individual's waiting time.
- **Behavior:** Counts carry through empty buckets. An incomplete backfill is
  unavailable, not an opening balance of zero. This is a count burn-up, without
  story points or estimates.

### D2. Throughput and elapsed completion time

- **Metrics:** Delivered roots per bucket and total; median, mean and p90 of
  `conclusionAt - rootCreatedAt` among qualifying delivered roots. Count and
  report deliveries excluded from durations due to missing/inconsistent times.
  This is **Elapsed time to completion**, including waits, not execution time,
  deployment lead time or active cycle time.
- **Cohort/source:** Root conclusion in the selected window, regardless of when
  it was created; A1/A2. Workflow grouping uses the root's delivery workflow.
- **Visualization:** Aligned small charts: throughput columns and duration
  lines (median solid, p90 dashed; mean in tooltip/table). Per-workflow aggregate
  table: deliveries, valid duration count, median, mean, p90 and exclusions.
  No list of individual completed items on the dashboard.
- **Historical context:** A disclosure named **Historical primary workflow
  completions** retains the current `work-item-throughput` count and duration
  statistics from `workflow-completion-facts`/`work-creation-facts`. State that
  it counts first primary completions, including events that do not establish
  work-concluding completion. Do not combine it with delivered roots. Show
  unverified root closures separately so older history does not look like a
  sudden performance collapse.

### D3. Resource per delivered work item

- **Metrics:** For each root delivered in the window, aggregate the selected
  resource over its root and delegated-descendant runs from creation through
  conclusion. Include all attempts and failed work, including runs outside the
  selected date window. Exclude runs started after conclusion; later delivery
  maintenance remains in period usage, not the original unit's completion cost.
  Duration means summed completed-run effort, which can exceed elapsed time
  when work is parallel.
- **Measurement eligibility:** Resolve the complete recorded descendant tree
  and associated runs first. For USD, each usage-eligible run must have a valid
  reported USD value. For tokens, each usage-eligible run must at least report
  valid input and output, and no invalid recorded cache counters; absent
  optional cache counters remain disclosed as unreported categories, never
  fabricated zeros. Call the result **Reported tokens per delivery**, not
  complete provider billing. For run effort, every
  included run needs a valid finished duration. A run still active at conclusion
  or finishing later makes that delivery incomplete for the affected measure;
  its final lifetime usage cannot be assigned to the pre-completion period.
  Unknown/missing associations or execution kind also prevent a claim of full
  measurement. Explicitly not-applicable runs do not make agent usage incomplete.
- **Population:** Only roots complete for the selected measure and having at
  least one applicable valid contributor enter its mean/median/p90. A purely
  deterministic root with no reported token/USD values has no token/USD unit
  cost; it still contributes duration and delivery count. Report measured,
  partial, no-measurement and invalid-association root counts separately.
- **Source:** Join A1/A2, current workflow associations, existing Run projections
  and public activity descriptors. Aggregate in the query; do not persist a
  cached lifetime total per root in v1. Never divide period usage by period
  deliveries: those are different cohorts.
- **Visualization:** Mean resource per delivered root as a line by completion
  bucket, optionally separate selected workflow lines. Tooltip/table includes
  median, p90, valid roots and measurement coverage. The aggregate table also
  shows the sum over those same measured deliveries. A methodology disclosure
  can show partial reported subtotals, explicitly excluded from the mean.
  Missing buckets are gaps; zero-valued measured deliveries remain observations.

### D4. Delivery activity and correction

- **Metrics:** Three independent counts over time: delivered roots (new
  definition above), accepted child results, and corrective activations.
  Accepted results count the first durable selection for each cohort/child;
  replays and refreshed selections do not add counts. Corrective activations
  require recorded replacement-child or delivery-maintenance provenance and an
  actual started run; count once per activation at its earliest run start.
  Multiple attempts do not multiply corrective activations.
- **Source:** Existing `delivery-activity-facts`, its typed public report/query
  capability and Run facts. Root/workflow filtering joins through recorded
  workflow/work ancestry. Reuse the existing provenance definition; expose a
  typed query adapter if needed, rather than reclassifying stage names.
  The current public reader merges global facts and drops row ownership; add a
  typed owned-fact reader preserving root workflow identity and earliest
  selection positions. Filter D4 by the root's delivery workflow, not an inferred
  executing workflow or a parsed opaque cohort/child key. Nested reservation
  stream ownership alone does not identify the actual executing parent.
- **Visualization:** Three aligned small count series, with independent totals
  and units. Do not stack or sum them as completed work. State **Recorded
  corrective activity**, not total rework, first-pass failure or human help.

### D5. How old is the outstanding work? (secondary disclosure)

- **Metrics:** Current outstanding root count and age (`now - createdAt`) in
  bands: under 1 day, 1–3 days, 3–7 days, 7–14 days, 14+ days. Include roots with
  no workflow in Unassigned. Show missing/invalid creation exclusions.
- **Source:** Latest root lifecycle/conclusion facts plus current Work views;
  use the same outstanding-membership rules as D1. A current closed or withdrawn
  item is never shown as outstanding just because its conclusion is unverified.
- **Visualization:** Horizontal age-band bars, labelled **Now — all outstanding
  roots**, independent of the selected period. This detects an ageing backlog
  without embedding an unfinished-work list. It is age since creation, not time
  spent in the current stage or wait.

## 5. Workflow performance dashboard

Question: **Are runs reliable, and which workflows, stages or activities consume
time or repeatedly block, reject or fail?**

Primary strip: runs started in period; failure rate (`failures/evaluated`);
Blocked + Waiting outcome count (split in tooltip); median valid run duration.
Resource unit affects W2/W3; it does not affect outcomes or the duration tile.

### W0. Operational state now

Compact secondary strip: active runs, currently blocked workflows, currently
waiting workflows. Use current Run/Workflow views and execution workflow
filtering. Derive current state from workflow status, not a retained block
reason. Label waiting **Waiting for signal**, not **Awaiting human approval**:
some signals are automated or intentionally gated. These are snapshots, not
counts of incidents in the selected period, and a human-gated workflow is not
automatically unhealthy.

### W1. Outcomes and reliability trend

- **Metrics:** All runs started in period, outcome counts, evaluated count,
  failure rate, Success rate, strict Done rate and rejection rate using section
  3.3. Retain blocked,
  waiting, active, cancellation, ambiguous and unknown counts independently.
  An execution that succeeded in transport but returned Failed is an activity
  failure; distinguish it from a runner/execution failure in breakdowns.
- **Source:** Existing Run views joined to execution workflow; activity outcomes
  are in `RunView.outcome`, including non-agent executions.
- **Visualization:** Stacked outcome-count columns with a failure-rate line on
  the same time axis, as requested during the working-preview review. Counts use
  the left axis; the rate has a labelled fixed 0–100% right axis and uses the
  same failure colour as the failed bars. Success/Done/rejection rates are available
  through the rate selector, default Failure. Rate tooltips show numerator, denominator
  and excluded count. Legend/table gives every outcome even if minor categories
  are visually grouped as Other. Selecting a workflow scopes every series in the chart.
- **Interpretation:** Recent start cohorts can be unresolved; show evaluated /
  total alongside rates. The failure count can fall relative to the old report,
  because rejected results now appear separately. Preserve legacy API behavior;
  the new UI explains this classification change in metric help.

### W2. Where time, resource use and unsuccessful outcomes concentrate

- **Metrics:** Per group: run count/share, each outcome count, failure/rejection
  rate with denominator, selected resource total and mean per contributing run,
  duration median/mean/p90, contributor counts and additional-attempt signal.
  Define additional attempts as `sum(max(0, runCountForActivation - 1))` within
  the selected start cohort; also show distinct activations and fraction with
  more than one run. This is within-window additional activity, not lifetime
  retry rate or proof of human intervention. Do not use attempt ordinal as a
  count of runs missing from the window.
- **Source:** Existing Run views and activation identity; workflow association
  supplies workflow name. Repository and other dimensions retain the existing
  typed lookup rules (section 7). No new run-history projection is needed.
- **Visualization:** Horizontal selected-resource bars and a sortable aggregate
  table. Dimension selector defaults to Stage within a selected workflow,
  otherwise Workflow. Offer Workflow, Stage, Activity, Runner, Model, CLI,
  Repository, Runner pool and Execution kind. Scope stage keys by workflow and
  activity, so unrelated stages named Review do not masquerade as one job.
  In the full-run Model/CLI table, show non-agent executions as Not applicable;
  reserve Unknown for agent runs missing identity. U2 instead expresses model/
  CLI share within agent work and reports the excluded non-agent count.
  Offer Totals / Mean per contributing run; default Totals. Always retain
  duration median and mean in the table, regardless of selected resource unit.
  Outcome-rate sorting provides failure and rejection hotspots without another
  chart or a speculative workflow funnel.

### W3. Is run resource use changing?

- **Metrics:** Mean selected resource per contributing run over start buckets,
  with total and `n` in the tooltip. For duration also return median and p90;
  median is the default duration line and mean remains available in the table.
  All outcomes may contribute valid usage/duration; failure does not erase cost.
- **Source:** Same Run cohort, usage and workflow grouping as W1/W2. Optional
  stage and activity selections from W2 scope this trend; display active filters.
- **Visualization:** Line chart, aggregate or up to four workflow series.
  Distinguish a change in mean from a change in total volume. Do not attribute
  movement to a model, prompt or workflow edit without corresponding evidence.

## 6. Usage dashboard

Question: **Where is execution resource going, how is work distributed across
CLIs/models, and how do models compare when doing a similar job?**

Primary strip: total runs; reported tokens with coverage; reported USD with
coverage; total valid run effort with duration coverage. These totals use the
period run-start cohort and include work on still-incomplete roots. They will
not generally reconcile to D3, which uses a completed-root lifetime cohort.

### U1. Resource consumption over time

- **Metrics:** Selected resource total per start bucket and overall, plus mean
  per contributing run and coverage. Include reported consumption on failed,
  cancelled or active runs when present; duration requires terminal runs.
  For Tokens provide a compact input/output/cache-read/cache-write breakdown
  with independent contributing counts, not inferred missing-category zeros.
- **Source:** Existing Run usage metadata and duration fields. Use a shared
  typed measurement extractor that preserves presence; the current helper
  returning zero for absent usage is not sufficient for the new contract.
- **Visualization:** Columns over time; optional workflow series are stacked
  only for additive totals of the same unit. Unmeasured buckets remain gaps,
  while measured zero buckets render zero. A token-category table can show
  reported subtotals even when category coverage differs; label that limitation.

### U2. Who is doing the work?

- **Metrics:** Run count and fraction of the selected run cohort; selected
  resource total, fraction of measured total and mean per contributor, with
  coverage. For model/CLI share, show both agent-run denominator and the number
  of non-agent/unknown runs excluded. Keep non-agent workload visible in the
  Execution kind breakdown. USD resource share is share of reported USD only,
  not share of a complete bill. If the measured total is zero, resource share
  is undefined, while recorded zero totals still display zero.
- **Source:** Recorded `runner.cli`, `runner.model`, `runner.name` and
  `runner.pool`; public activity execution kind; workflow/stage/activity and
  repository joins. Do not map runner names to a presumed CLI/model, or infer
  deterministic execution solely from absent runner metadata.
- **Visualization:** Horizontal share bars, default CLI, with a shared dimension
  selector for the same dimensions as W2 and a complete aggregate table. Run
  share is default; selected-resource share is optional. Unknown agent CLI/model
  stays visible rather than disappearing from its denominator. Resource unit
  changes U1 and compatible U2 columns only.

### U3. Model comparison for similar work

- **Required context:** Choose one execution workflow, one stage and one
  activity. Auto-select the fingerprint if exactly one is present; require a
  fingerprint selection when several are present. Offer Unknown as a separate
  context, never silently mixed with a known fingerprint. Until context is
  selected, show a short selection prompt, not a global model ranking.
  Changing workflow resets invalid stage/activity
  choices. A comparison needs at least two recorded models; one model is useful
  descriptive data and is labelled as such.
- **Rows/metrics:** Group by recorded CLI + model, optionally runner/effort
  detail. Show runs, evaluated runs, Success/Done/failure/rejection rates, duration
  median/mean/p90, reported tokens and reported USD totals/means with their own
  denominators. Non-agent runs are excluded with a visible count; agent runs
  missing model identity form Unknown. Require no new provider telemetry.
- **Source:** Existing Run outcome/usage/duration/identity and workflow views,
  including recorded `workflowDefinitionFingerprint` when present. Fingerprint
  is workflow-definition context, not a promise that prompts, model versions,
  input difficulty or runner configuration were identical.
- **Visualization:** Sortable comparison table; selected resource mean can be a
  small aligned bar column. Default alphabetical model order, not a winner
  score. Show small samples and missing coverage prominently. Fixed job context
  reduces task-mix bias but does not establish causal superiority, response
  quality or randomized evaluation. Reviewer rejection can reflect correct work.

### U4. System activity (secondary disclosure)

Retain events recorded, work items created and runs started **today UTC**, from
`operator-analytics` and the existing metrics endpoint. These existing counters
include child work and differ from root deliveries. Keep the separate UTC-day
label and manual refresh; the shared rolling window does not reinterpret this
endpoint. Its three counters reconcile to their own existing projection, not
necessarily the dashboard's broader preparation-start Run count.

## 7. Source map and query implementation

| Source                                       | Already available facts                                                                                                                                                                    | Consumers / limits                                                                                                                                                                                                                                                                                                                                                                     |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Execution `execution` projection / `RunView` | Run ID, activation, attempt, workflow/group, activity/stage, preparation/execution/finish timestamps, status, typed activity outcome, runner identity/CLI/model/pool, agent usage metadata | W0–W3, U1–U3, D3; fold lifecycle updates once per Run ID.                                                                                                                                                                                                                                                                                                                              |
| Orchestration workflow views                 | Work association, workflow name, fingerprint, parent instance, current status/wait                                                                                                         | Grouping, W0, model context. Current wait/block fields are not historical intervals or intervention evidence.                                                                                                                                                                                                                                                                          |
| Work views and creation facts                | Work identity, creation time, recorded delegation/root and current lifecycle                                                                                                               | D1–D5; A1 retains the small historical lifecycle facts missing from current views.                                                                                                                                                                                                                                                                                                     |
| `workflow-completion-facts`                  | First primary completion per work, independent of `concludesWork`                                                                                                                          | D2 historical context only; do not redefine or mutate this existing contract.                                                                                                                                                                                                                                                                                                          |
| `delivery-activity-facts`                    | First child selection and explicit correction provenance                                                                                                                                   | D4; reuse the public delivery report logic, adding typed grouping support if needed.                                                                                                                                                                                                                                                                                                   |
| Resource views/correlation                   | Canonical repository identity                                                                                                                                                              | W2/U2 Repository dimension, using the existing Repository → PullRequest → Issue priority and ascending resource-ID tie break. Unknown if unresolved; count each run once. This is a current correlation, not a historical repository snapshot.                                                                                                                                         |
| `ActivityRegistry` descriptors               | Agent/script/deterministic execution kind                                                                                                                                                  | Coverage and execution-kind grouping. This is classification from registered activity definitions; disclose that history is not a recorded execution-kind snapshot. Unknown/unregistered activities remain Unknown. If an activity changes kind under the same identity, do not claim historical classification is exact; preserving that snapshot is a future instrumentation change. |
| `operator-analytics`                         | Daily event/work/run-start counters                                                                                                                                                        | U4; unchanged.                                                                                                                                                                                                                                                                                                                                                                         |
| New A1/A2                                    | Work lifecycle boundaries and explicit configured conclusions                                                                                                                              | Delivery cohort, opening outstanding balance, verified completion and root lifetime joins.                                                                                                                                                                                                                                                                                             |

For the active dashboard, materialize each required maintained Run/workflow
namespace once, build identity/group lookup maps, then process cancellable,
yielding in-memory batches for each independently requested panel. Share the
materialized population across panel requests using one captured absolute end
time and a small, bounded, short-lived cache; cache extracted views rather than
projection wrappers retaining event arrays. Each panel computes only its product.
One slow or failed panel must not hold the other panels' data or rendering.
`ProjectionStore.list(namespace)`
currently materializes a whole namespace; it has no paging/cancellation port.
Do not describe this as bounded storage reads or promise cancellation of an
in-progress list call. Avoid one full scan per chart or one query per delivered
root. Read older runs for the selected completed-root cohort in D3; a selected
period is not permission to truncate its lifetime effort. Reuse existing indexes
where helpful, but a new analytics index or daily aggregate is not required until
measurement shows a query bottleneck. Support request cancellation and yield
between batches as existing reports do.

Keep existing report IDs/response semantics and metrics endpoint compatible.
Introduce an additive typed dashboard API under observability:
`GET /api/v1/observability/dashboards/{delivery|workflows|usage}`. Panels lazy-load
both components and data independently, with separate query keys, loading and
retry boundaries; a tab-wide monolithic request is not the UI dependency.
For the Workflow review preview, optional `panel=summary|outcomes|resources|stages`
returns a discriminated product with shared window/filter context and only that
product's fields. Omitting `panel` may retain a full response for reconciliation.
All panels in a refresh use the same captured absolute `to`. Shared storage I/O
must not inherit one consumer's AbortSignal; failed materialization must be
retryable. Bound snapshot retention explicitly (the preview uses two populations
for five seconds) without durable cubes or new projections.
Accept `window=1d|7d|30d`, absolute `to`, `resolution=auto|detailed`, workflow,
resource unit and relevant dimension/context filters. Permit up to four repeated
`compareWorkflow` parameters for chart series within the selected population;
reject repeats for scalar parameters. A comparison selects plotted series, not
a different cohort for the summary strip. Validate closed choices, unknown
parameters, identifiers and bounds through the existing API problem contract.
The API returns resolved absolute bounds, units, cohort labels, group identifiers,
typed panel products and coverage, rather than chart-library
configuration. Specify the concrete TypeScript contracts before implementation.

All resource products must represent nullable values explicitly and carry their
own coverage. Example shape, not an existing API:

```ts
type Measurement = {
  sum: number | null;
  mean: number | null;
  median: number | null;
  p90: number | null;
  contributingCount: number;
  eligibleCount: number;
  missingCount: number;
  invalidCount: number;
  notApplicableCount: number;
};
```

For each measure, `eligibleCount = contributingCount + missingCount +
invalidCount`; not-applicable observations are outside that denominator. If an
observation has both invalid and missing components and no valid subtotal,
classify it once as invalid at that measure's level. Token category coverage is returned separately from
the reported-token subtotal. D3 additionally returns root measurement status
counts so incomplete units cannot vanish without explanation.

Use maintained checkpoint metadata for `meta.position`, `meta.asOf` and
model-specific readiness. These are background progress markers, not a
request-time journal-head check or a fully consistent historical snapshot.
During a new projection's initial backfill, do not serve a partial opening
balance or delivery lifetime cohort as complete: require the required initial
rebuild to finish. After that, retain the established bounded-lag policy and
show freshness. Delivery can return `analytics-not-ready` while Workflow
performance and Usage remain usable; never make an unrelated report depend on
the new models. Queries must not repair projections or scan the journal.

## 8. New projection inventory and domain boundaries

Create a small internal **analytics application module** owning the new facts,
cohort policies and dashboard query contracts. It is a read-side module, not a
new business write domain or separately deployed service. Give it the usual
`MODULE.md`, `module.json` and public `index.ts`; declare the allowed dependency
edges. Bootstrap composes and registers the projections with the existing
Eventing runtime. Surfaces call typed queries and never reconstruct events.

Analytics consumes public typed selectors/contracts from Work, Orchestration and
Execution. The operational modules must not import Analytics or learn dashboard
concepts. Preserve existing operational and report projection ownership; no
blanket migration is necessary. Use pure, rebuildable `ProjectionStore` models,
not processor recovery state. New projections may duplicate a few immutable
identity/timestamp facts to support their own questions; they must not become a
second operational workflow state machine.

### A1. `analytics-work-lifecycle` — first release

One row per WorkItem, keyed by its stream identity. Each timestamp/position pair
is a small fact, not a copied event envelope or event log. All listed persisted
fields are new in this analytics projection; none is added to `WorkItemView`.

| Field             | Type / source                                                                | Why needed                                                                                                                                       |
| ----------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Key: `workItemId` | Owning typed Work stream ID                                                  | Identity, joins and deduplication.                                                                                                               |
| `created`         | Optional `{ at, position }` from first decoded `WorkEventType.ItemCreated`   | Root intake, opening balance, elapsed/age and lifetime boundaries. Optional until creation is seen; missing stays missing.                       |
| `rootWorkItemId`  | `ItemCreated.payload.delegation.rootWorkItemId`, otherwise the work's own ID | Roll up descendant effort; distinguish roots without deriving ancestry from links. Missing creation means unknown ancestry, not an assumed root. |
| `closed`          | Optional first `{ at, position }` from `ItemClosed`                          | Remove closed roots from outstanding; distinguish closure without verified conclusion.                                                           |
| `cancelled`       | Optional first `{ at, position }` from `ItemCancelled`                       | Non-delivery scope exit; do not count cancellation as completion.                                                                                |
| `deleted`         | Optional first `{ at, position }` from `ItemDeleted`                         | Historical scope exit when current lists hide deleted work.                                                                                      |

`at` is the owning event's decoded `occurredAt`; `position` is its global journal
position. Fold each field idempotently by first qualifying journal occurrence.
Keep historical rows after deletion. Current Work lifecycles have no reopening
event; a future reopening contract requires a revised analytics lifecycle model,
not inference from a later current view.

### A2. `analytics-work-conclusions` — first release

One row per workflow instance. The small start association lets the pure
per-instance fold retain completion provenance; it does not copy the current
workflow state or every stage transition.

| Field                     | Type / source                                                                                      | Why needed                                                                                 |
| ------------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Key: `workflowInstanceId` | Owning typed workflow stream ID                                                                    | Associate completion and runs without duplicating a run ledger.                            |
| `workItemId`              | `InstanceStarted.payload.workItemId`                                                               | Join to A1 and root ancestry.                                                              |
| `workflowName`            | `InstanceStarted.payload.workflowName`                                                             | Stable root delivery-workflow attribution.                                                 |
| `primary`                 | No `parentWorkflowInstanceId` in the decoded `InstanceStarted` union                               | A child workflow cannot conclude its parent work for delivery counting.                    |
| `startedPosition`         | Global position of first `InstanceStarted`                                                         | Deterministic first-primary workflow association.                                          |
| `workConclusion`          | Optional first `{ at, position }` from `InstanceCompleted` whose payload has `concludesWork: true` | Configured completion timestamp/cohort; do not reuse an earlier non-concluding completion. |

Select/decode events through the owning Orchestration public contracts. A
completed event with no conclusion flag leaves `workConclusion` absent; do not
infer false, failure or successful work delivery. A1 closure and existing legacy
completion facts supply historical context. Project both primary and child
instance associations, but only primary instances on non-delegated WorkItems
qualify as delivered roots. Choose a root's first qualifying conclusion in the
query by position; no additional per-root delivery-total projection is required.

### Fields explicitly unnecessary for the first release

Do not add `completedAt`, `humanInterventionCount`, `everBlocked`, cumulative
cost/tokens, stage dwell time or analytics-specific flags to Work/Workflow/Run
views. Do not snapshot prompts/models/configuration just for this release.
Recorded Run CLI/model and existing workflow fingerprint already enable the
initial usage/context views. No separate run-analytics ledger, interval ledger,
model-dimension projection, daily cube or per-root-cost projection is proposed.

## 9. Effort and delivery sequence

Effort is relative engineering scope, not a calendar estimate. Query-only means
no new durable event capture, not that implementation or UI testing is free.

| Work package                                                                               | Relative effort          | Deliverable and reason                                                                                                                    |
| ------------------------------------------------------------------------------------------ | ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Shared presence-aware metrics, outcome definitions, rolling windows, typed dashboard API   | Medium                   | Correct denominators and reusable cohorts underpin every view.                                                                            |
| Workflow performance and Usage on existing facts                                           | Medium                   | W0–W3/U1–U4 reuse a small set of grouped queries and chart/table components; operator value without producer changes.                     |
| A1/A2, registration, rebuild/readiness and root joins                                      | Medium                   | Necessary historical facts for a credible burn-up and configured completion; avoid changing operational models.                           |
| D1/D2/D4/D5                                                                                | Medium, after A1/A2      | Throughput, backlog, elapsed time and preserved delivery activity.                                                                        |
| D3 completed-root lifetime resources                                                       | Medium, after root joins | Higher query/coverage complexity, but directly answers cost of completing work. Keep in v1 rather than replacing with a misleading ratio. |
| UI composition, Recharts integration, mobile/accessibility and surface regression coverage | Medium                   | Reuse chart/table patterns across all three tabs; no custom chart engine.                                                                 |

Implement foundations, then existing-fact operational/usage panels, then delivery
facts/panels and completed-root resource aggregation. These are incremental work
packages within the proposed first release, not permission to omit D3 silently.
Review a measured implementation before adding indexes/cubes or a fourth view.
Update current-state API/reference docs only as behavior actually ships.

## 10. Optional follow-ups and what deferral loses

### F1. Unexpected human intervention — first instrumentation follow-up

Question: **What fraction of completed roots needed unexpected human help, and
which workflows need more supervision than intended?** This is valuable but not
equivalent to “ever blocked”, an operator-labelled event, or an approval wait.
Existing actor/authority metadata is not reliable enough to derive it: automated
resource-transition signals can carry human authority, while some effective
retry paths have system provenance. Accepted budget extensions also need a
parent-workflow join. A quick proxy would misstate product autonomy.

Definition when supported: among completed roots with complete intervention
capture across their creation-to-conclusion lifetime, count those with at least
one effective **unexpected human-help action**, on the root or any descendant.
Include human clarification/unblocking, accepted human retry/restart, manual
ambiguous-run resolution and human budget extension. Count a root only once in
the percentage, even after several actions. Include pre-window actions. Exclude
rejected/no-op/duplicate commands and automatic recovery. Planned reviews and
approvals are a separate classified measure. Show **Completed without recorded
unexpected help** as the complement only within that covered cohort. Intentional
human gating is descriptive, not a bad score or an implied target of zero.

The eventual Delivery panel is a percentage trend by root completion bucket,
with covered completions, helped roots and help-free roots in the tooltip. Show
planned-gate participation as a separate count/percentage series, not subtracted
as failure. An operator may need both kinds of help on one root, so these are
overlapping measures. Add a help-type aggregate table for investigation; no
single cross-workflow autonomy ranking.

Proposed follow-up projection inventory, subject to proving event provenance:

| Projection / field                                                                  | Source                                                                                           | Purpose                                                                                                                                                                                                   |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `analytics-intervention-facts`, key `sourceEventId`                                 | Effective accepted domain action's event ID                                                      | Idempotence and traceable evidence.                                                                                                                                                                       |
| `targetKind`, `targetId`                                                            | Typed workflow/run/budget-request target on that event                                           | Resolve action to workflow and then root, without copying operational state.                                                                                                                              |
| `operation`                                                                         | Accepted retry/restart/clarification/resolution/extension contract                               | Distinguish the help supplied.                                                                                                                                                                            |
| `classification`                                                                    | Proven initiator and action purpose: unexpected human / planned human gate / automatic / unknown | Keep planned approvals separate; do not infer from authority alone.                                                                                                                                       |
| `actionId`                                                                          | Stable effective command/causation identity                                                      | Deduplicate multiple facts for one human action.                                                                                                                                                          |
| `occurredAt`, `sourcePosition`                                                      | Accepted event envelope                                                                          | Lifetime membership, audit and coverage boundaries.                                                                                                                                                       |
| `analytics-budget-request-links`, key `requestId`, field `parentWorkflowInstanceId` | `GroupBudgetExhausted.payload`                                                                   | Join a later `GroupBudgetGranted` request to the parent/root. Grant alone does not supply that association. This can be an internal fact family of the intervention projection, not a separate processor. |

Also retain a truthful capture-start/coverage boundary. If accepted action
events cannot prove human origin and purpose, the owning domain needs a small
operational provenance contract for effective actions, with stable action ID,
initiator and purpose. Those are domain audit facts, not dashboard counters.
Specify exact event payload changes after an attribution audit; none is approved
or required by this first-release spec. Do not backfill unverifiable history as
zero interventions. Relative effort: **High** because correctness crosses
several effective-command paths and historical coverage.

Deferral loses a defensible autonomy/intervention percentage and its trend.
First-release blocked/waiting outcomes, current state, additional attempts and
corrective activity remain useful diagnostics but must not carry that label.

### F2. Stage elapsed time, waiting and workflow funnels

Question: **Where does end-to-end time accumulate, and at what transition does
work stop progressing?** Current per-run time identifies expensive execution;
it does not identify queueing, inter-run waits or approval dwell time.

Later add analytics-owned `analytics-stage-intervals` and
`analytics-wait-intervals` facts sourced from
typed orchestration transitions. Necessary fields: workflow/activation identity,
stage and visit ordinal, entered/exited timestamp and source position, exit
outcome/transition, and wait kind/purpose where recorded. Repeated stages,
parallel children, open/censored intervals and overlapping waits require explicit
rules before aggregating elapsed time or execution/wait fractions. A planned
human gate is not a failed funnel step. Relative effort: **High**.

The eventual workflow panel uses stage elapsed-time median/p90 bars, separate
waiting/execution summaries with explicit overlap rules, and transition outcome
counts. Only show a funnel for a selected workflow/version with a defined entry
cohort, unique-work/visit counting, branches and observation horizon. It must
distinguish still-in-progress work from genuine exits.

Deferral loses historical dwell-time, flow-efficiency, transition conversion and
defensible first-pass workflow completion. Retain rejection/blocking hotspots
and run duration now. Never approximate a funnel by putting raw stage run counts
in sequence: retries, branches and child workflows violate that interpretation.

### F3. Rich drill-through and comparison periods

- **Filtered operational drill-through:** link a bucket/group to a correctly
  filtered Runs/WorkItems page, preserving context. Existing lists do not accept
  every required analytics filter; expanding them is a separate API/UI task.
  Until supported, offer data tables and existing direct detail links only when
  valid. Do not display a link that silently discards filters. Relative effort:
  **Medium**; loss is a slower journey from aggregate symptom to specific work.
- **Custom dates, 90-day ranges and previous-period deltas:** reuse explicit
  cohorts and units, then measure query scale and define comparison alignment.
  Historical-end snapshots need additional state history; period trends alone
  do not. Relative effort: **Low–Medium** for period queries, higher for true
  historical snapshots; loss is longer-term/adjacent-period comparison.
- **Prompt/model/configuration change markers and causal evaluation:** existing
  workflow fingerprint can bound a comparison but cannot identify every relevant
  edit or input-difficulty change. Durable configuration provenance and controlled
  evaluation need separate design. Relative effort: **Medium–High**; loss is
  explanation/causality, not the ability to see cost or failure trends now.
- **Analytics indexes/materialized buckets:** add only after measured query
  cost justifies them. Relative effort: **Medium**; loss is scale headroom,
  not a metric in the initial dataset.

## 11. Acceptance and validation

Implement meaningful domain/query, API and web coverage for the changed surface.
Use typed deterministic fixtures and fake adapters; no live provider/token
spending is required. At minimum prove:

1. Missing USD is absent from sum/mean and its denominator; explicit USD zero
   contributes. All-missing sums are null. Partial token counters retain presence
   and category coverage. Invalid and not-applicable values are distinguishable.
2. All panels in a tab share bounds; seven days includes today and is 168 hours
   across time zones/DST. Boundary events obey `[from,to)`. Count, rate, average
   and cumulative empty buckets follow their different rules.
3. Nested descendants, watch-child workflows sharing the root WorkItem, and
   repeated child completions add effort without adding
   root deliveries; duplicate/replayed facts cannot increment counts. An earlier
   non-concluding completion cannot steal the later configured completion date.
4. Unflagged completions, including current non-concluding routes, are
   historical context, not asserted configured
   deliveries. Closed unverified roots leave outstanding work separately from
   cancellation and delivery. Deleting an already delivered root does not erase
   its historical delivery or subtract scope twice.
   Cover close-before-conclusion and conclusion-before-close as verified
   deliveries, an arbitrary close without conclusion as unverified, and prior
   cancellation/deletion as disqualifying. Include closure before the window
   with an explicit conclusion inside it and verify retrospective opening/gap
   reconciliation without double-counting an exit.
5. Opening outstanding work includes old roots; intake, deliveries and exits
   reconcile to the end gap. Missing creation/timestamp inconsistencies remain
   visible exclusions. Age bands use current outstanding work independently of
   the selected period, and exclude closed/cancelled/deleted items.
6. D3 includes pre-window ancestor/descendant runs and failed attempts, excludes
   post-conclusion work and keeps incomplete units out of comparable means.
   Parallel effort can exceed elapsed time. Agent and deterministic roots have
   distinct usage eligibility; zero is never used for unknown cost.
7. Run lifecycle updates count once; deterministic outcomes use typed activity
   outcomes, including Integrated as a distinct successful/evaluated result.
   Strict Done and broader Success rates differ; raw unknown/custom kinds remain
   visible outside the evaluated denominator. Rejections/waits are not failures;
   rate denominators exclude active,
   cancelled, ambiguous and unrecognized outcomes. Small/empty samples display
   counts and gaps correctly. Additional attempts use actual cohort Run IDs.
8. Accepted child results/corrective activations retain their existing durable
   provenance/deduplication rules; arbitrary review/QA names add no correction.
9. Every existing breakdown dimension is still reachable. CLI/model unknowns
   and non-agent work are visible in the correct populations. Matched-model
   context is explicit, fingerprint unknowns remain separate, and resource
   coverage cannot imply an unmeasured provider is cheaper.
10. A1/A2 rebuild deterministically, survive restart and keep deleted lifecycle
    facts. No API request reads the journal or advances processors. Incomplete
    initial backfill cannot fabricate opening balances; unrelated run/usage
    views stay usable. Architecture checks enforce public imports and ownership.
11. Existing report/metrics contracts remain compatible; new typed API products
    reconcile their counts, sums, table rows and bucket data within a response.
    URL/storage precedence, per-tab unit scope, cancellation and refresh work.
12. Real-browser desktop and narrow-mobile checks cover all tabs, keyboard/focus,
    chart tables, loading, no data, partial coverage, building, stale and error/
    retry states. Record active-tab latency and web bundle change against the
    current implementation; rendering another tab must not load every dataset.

During implementation run focused query/API/web tests first, then the required
agent finishing gate before a PR, as directed by
[AGENTS.md](../../AGENTS.md). Significant UI changes also require the focused
real-browser checks in the web design guide. This specification alone changes
no runtime behavior and does not require the application test suites.
