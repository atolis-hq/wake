# Analytics metric review

Date: 2026-11-29. Status: prepared for Jon's review; not approval to implement.
Tracks [issue #1117](https://github.com/atolis-hq/wake/issues/1117).
The [dashboard specification](2026-11-29-analytics-dashboards.md) defines the
full release. This packet isolates the decisions needed before the visual slice
and analytics fact projections proceed.

## Two decisions found by the contract audit

The Sol audit identified two draft-spec errors. A focused Sonnet review checked
the closure path and confirmed both can be corrected without new producer
fields. The following recommendations are incorporated into the draft spec for
review; neither has been treated as approved.

| Decision                                                         | Recommendation                                                                                                                                                                                                                                                               | Consequence / alternative                                                                                                                                                                                                                                                                                                                                                                                                          |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Can a recorded conclusion verify an already closed root?         | **Yes.** An explicit configured primary `concludesWork: true` remains delivery proof when Work closes first. Prior cancellation/deletion still disqualifies. Closure alone never proves delivery.                                                                            | Wake deliberately supports close-then-conclude after its merge succeeds; the original blanket prior-closure exclusion incorrectly loses those deliveries. Use conclusion time and retrospectively treat the root as one delivery, not both an exit and delivery. No additional fields are needed. Requiring a separate causal link would add producer work without improving this definition; opaque ID parsing is not acceptable. |
| How should Integrated and custom activity outcomes affect rates? | Keep **Integrated** separate from Done, include both in evaluated runs, and offer Success rate = (Done + Integrated) / evaluated. Keep strict Done rate = Done / evaluated. Unknown/custom kinds remain visible as Other and outside evaluated runs until mapped explicitly. | Integrated is an existing successful built-in result of work already integrated, not an execution failure or another root delivery. The original enumeration incorrectly excluded it. Every panel must share one mapping; the existing legacy report remains unchanged.                                                                                                                                                            |

## Confirmed foundations and their consequences

These restate the proposed/agreed foundations so implementation can use them
consistently; no evidence from this audit requires reopening them.

- **Delivery:** the first explicitly work-concluding primary completion of a
  top-level WorkItem, not each child/workflow/run. Missing conclusion flags mean
  **no recorded work-concluding completion**, not necessarily legacy or failure:
  current non-concluding routes also omit the flag. Keep the historical
  first-primary-completion report separate. Verified historical counts can be
  smaller than the existing report without implying worse performance.
- **Attribution:** first primary workflow started for the root, by journal
  position; descendant effort rolls up regardless of executing workflow.
  Restarts/later workflow changes do not move root intake between workflows.
- **Comparable unit resources:** only deliveries complete for the chosen measure
  enter its mean, with coverage/exclusions visible. Missing USD on one eligible
  agent attempt can exclude the root's USD mean while its tokens qualify. Keep
  partial known subtotals separately labelled rather than advertising cheaper
  incomplete units.
- **Reliability:** Failure = execution failure + activity Failed, divided by
  evaluated outcomes. With the proposed correction, evaluated includes Done,
  Integrated, execution/activity failure, Rejected, Blocked and Waiting. Neither
  Done nor Success rate is generally the complement of Failure rate. Normal
  gates/rejections are signals, not presumed failures. Show excluded counts.

Already agreed and carried through: root deliveries only; children contribute
effort; comparisons primarily within a workflow; null/missing values never
become zero; recorded zeros count; planned human gates are descriptive;
unexpected human help includes extensions. Reliable intervention rate remains a
follow-up, because recorded blocking/authority is not reliable human attribution.

## Worked example: period consumption versus completion cost

This is a fictional deterministic example, not a production-data observation.
The selected window is **22 November 12:00 through 29 November 12:00 UTC**.
Root R was created on **21 November 08:00** and explicitly concluded on
**25 November 12:00**. It has a delegated child A and nested child B. Their
creation/completion does not add root deliveries. A watch-child workflow acting
on R is also included in R's effort; it is not another WorkItem delivery.

| Run | Work / execution context                | Start → finish (UTC, November) | Duration | Reported tokens | Reported USD      | Membership                            |
| --- | --------------------------------------- | ------------------------------ | -------- | --------------- | ----------------- | ------------------------------------- |
| r1  | R, primary agent work                   | 21 09:00 → 10:00               | 1 h      | 100             | **0.00 recorded** | Lifetime only: before selected period |
| r2  | A, agent execution failed               | 23 09:00 → 11:00               | 2 h      | 150             | **Missing**       | Lifetime and period                   |
| r3  | A, same activation as r2, next run Done | 23 12:00 → 15:00               | 3 h      | 250             | 0.60              | Lifetime and period                   |
| r4  | B, scripted work Done                   | 24 09:00 → 09:30               | 0.5 h    | Not applicable  | Not applicable    | Lifetime and period                   |
| r5  | R, deterministic activity Done          | 25 11:00 → 11:15               | 0.25 h   | Not applicable  | Not applicable    | Lifetime and period                   |
| r6  | R, subsequent agent activity Done       | 26 10:00 → 10:45               | 0.75 h   | 300             | 0.20              | Period only: after conclusion         |
| r7  | R, watch-child agent workflow Done      | 24 10:00 → 10:15               | 0.25 h   | 50              | 0.10              | Lifetime and period                   |

For this base example all agent runs have valid input/output counters and
explicitly recorded zero cache counters. The tokens column is their normalized
sum. Non-agent activities have no usage measurement and are not made zero-cost
agent runs. Every run other than r2 has a recognized Done activity outcome.

The expected answers are:

- **Root flow:** opening outstanding R = 1; new roots = 0; root deliveries = 1;
  non-delivery exits = 0; ending outstanding = 0. A/B do not add intake or output.
  Work in scope stays at 1 and Completed in window rises from 0 to 1.
- **Elapsed completion time:** 100 hours, from R's creation to conclusion.
- **Completed-root run effort:** 7 hours across six lifetime runs. The date
  filter must not drop r1, and later activity r6 must not enter this total.
- **Completed-root reported tokens:** 550, from four applicable agent runs.
  R supplies one token unit-cost observation and one run-effort observation.
- **Completed-root USD:** the known subtotal is USD 0.70, reported for three of
  four applicable agent runs. R is partial for USD and supplies **no observation**
  to the comparable USD-per-delivery mean. With only R in the cohort, that mean
  is No data, not USD 0.70 and not zero.
- **Period usage:** six runs, 750 reported tokens, USD 0.90 known subtotal and
  6.75 hours of valid run duration. These use r2–r7, so they legitimately differ
  from R's lifetime totals. USD coverage is three of four applicable agent runs.
- **Period failure rate:** one execution failure / six evaluated runs = 16.7%.
  Done rate is five / six = 83.3%. These happen to complement in this example;
  adding a Waiting or Rejected result breaks that coincidence.
- **Within-window additional attempts:** r2/r3 share one activation, giving one
  additional run; five distinct activations, one with multiple runs. This does
  not establish human intervention or count as a corrective activation without
  separate durable correction provenance.

Sensitivity cases that implementation fixtures must cover:

1. If r2 explicitly reports USD **0.00**, all four lifetime agent runs have USD
   values. R contributes one USD-per-delivery observation of **0.70**. The two
   explicit zeros remain contributors; do not divide by all six lifetime runs.
2. If another related run starts before R concludes but finishes afterward,
   its final usage cannot establish pre-conclusion cost. Mark R incomplete for
   affected unit measures; retain known partial subtotals and exclusion counts.
3. If r7 omits a cache counter, keep its valid reported input/output contribution
   but disclose that category's lower coverage. Never fabricate a cache zero or
   describe the result as complete provider billing.
4. If the work is closed without a recorded explicit work-concluding completion,
   classify the scope exit as **Closed, completion unverified**. Show legacy
   primary completion separately, rather than asserting a delivery or leaving a
   closed item in the outstanding backlog.
5. If closure is followed by an explicit qualifying conclusion, count one
   delivery at conclusion time. Resolve that disposition before building the
   burn-up: the closure is not also an unverified scope exit. Even if closure
   preceded the window, include R in retrospective opening outstanding until
   its conclusion. This can revise historical buckets when new proof arrives;
   it is reporting-cohort history, not an operational Open-state snapshot.
   Prior cancellation/deletion still prevents the delivery.
6. If r5 returns Integrated instead of Done, the period still has six evaluated
   runs and one failure. Strict Done becomes 4/6; Success remains 5/6. If r5
   instead returns an unrecognized custom kind, retain it as Other and exclude
   it from the evaluated denominator, with the exclusion visible.

## Source feasibility and implementation boundaries

The existing public contracts supply the required identities and measures:

| Question                                                       | Evidence / source                                                                                                                                      | Implementation consequence                                                                                                                                                                                                  |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Which WorkItem owns a run?                                     | `RunView.workflowInstanceId`; workflow view/start association supplies `workItemId`.                                                                   | Join Run → workflow → work → recorded root. Include all associated workflows, not only the root's primary instance.                                                                                                         |
| Which child belongs to which root?                             | `WorkDelegation.rootWorkItemId` and `ancestors`, recorded in Work creation.                                                                            | Nested children roll up without parsing links or objectives. A1 needs only the recorded root ID, not another copied tree.                                                                                                   |
| Is a workflow a primary instance?                              | `InstanceStarted` is a typed primary/child union; watch children carry `parentWorkflowInstanceId`.                                                     | A2 can retain a primary marker. Watch children add run effort but not another configured root conclusion.                                                                                                                   |
| Was the completion work-concluding?                            | `InstanceCompleted.concludesWork?: true`; current legacy completion facts retain only the first completion.                                            | A2 must retain the first explicitly concluding completion independently of an earlier non-concluding completion.                                                                                                            |
| Is missing usage distinguishable from zero?                    | `AgentRunResponse.metadata` preserves absent keys/null; existing `agentTokenUsage` converts missing values to zero.                                    | Add a presence-aware public measurement boundary. Do not reuse the zero-returning helper for new products or silently change the legacy API.                                                                                |
| Does retained coverage prove original provider coverage?       | Some adapters normalize absent cache fields to recorded zero; others preserve optional fields, and some discard a usage block missing required fields. | Describe coverage of retained normalized measurements. Query code cannot reconstruct lost provider-field presence or discarded USD. No instrumentation expansion is proposed.                                               |
| Do deterministic executions have outcomes?                     | `RunView.outcome` is independent of optional `agent` telemetry.                                                                                        | Use typed activity outcomes for all execution kinds, not `agent.outcome` alone.                                                                                                                                             |
| Is historical execution kind recorded per run?                 | `ActivityRegistry.describe().executionKind` is available, but `RunView` has no stored kind.                                                            | Registry classification is useful but is current-definition context. Unknown/unregistered or historically changed definitions must not be advertised as proven historical kind. No new operational field is proposed in v1. |
| Are historical stage waits/interventions derivable accurately? | Workflow views are latest state; authority/actor is not a reliable human-help classifier.                                                              | Do not substitute current state, sticky block reasons or run retries for these deferred histories.                                                                                                                          |
| Can storage reads themselves be paged/cancelled?               | `ProjectionStore.list(namespace)` returns the full namespace and has no paging/cancellation parameters.                                                | Materialize once, then use cancellable/yielding in-memory batches. Streaming storage would be a separate Eventing capability change, not an assumed dashboard feature.                                                      |

Relevant active sources:

- [Work delegation contract](../../src/work/contracts/commands.ts) and
  [Work events](../../src/work/contracts/events.ts).
- [Workflow events](../../src/orchestration/contracts/events.ts),
  [workflow views](../../src/orchestration/contracts/views.ts), and
  [current completion facts](../../src/orchestration/application/analytics-facts.ts).
- [Run view](../../src/execution/contracts/views.ts),
  [usage boundary](../../src/execution/contracts/runner.ts), and
  [current outcome mapping](../../src/execution/application/run-report-definitions.ts).
- [Activity descriptors](../../src/activities/contracts/registry.ts) and
  [work conclusion behavior](../../src/control-plane/application/conclude-completed-work.ts).
- [Close-then-conclude policy](../../src/control-plane/application/work-cancellation-policy.ts),
  [delivered-workflow guard](../../src/orchestration/application/conclude-delivered-workflow.ts),
  [closure-ordering and denied-merge coverage](../../test/integration/bootstrap/policy-blocked-merge-recovery.test.ts),
  [outcome vocabulary](../../src/activities/contracts/vocabulary.ts), and
  [ProjectionStore port](../../packages/eventing/src/projections/projection-store.ts).

This review does not add producer instrumentation, touch Wake home, or claim a
measured production percentage of fully covered roots. Once the new facts exist,
the first D3 integration fixture and a bounded representative query should expose
the actual coverage and latency before adding indexes or cached totals.

## Proposed persisted fields: confirmation inventory

Only the following first-release analytics fields are proposed. All timestamps
come from decoded event `occurredAt`, paired with global journal position.
No operational Work/Workflow/Run projection receives analytics fields.

| Projection                      | Field                            | Source                                                        | Needed for                                                  |
| ------------------------------- | -------------------------------- | ------------------------------------------------------------- | ----------------------------------------------------------- |
| A1 `analytics-work-lifecycle`   | Key `workItemId`                 | Typed Work stream ID                                          | Identity and joins.                                         |
| A1                              | `created: {at, position}`        | First `ItemCreated`                                           | Intake, opening balance, age and elapsed/lifetime boundary. |
| A1                              | `rootWorkItemId`                 | Creation delegation root, otherwise own ID                    | Root versus delegated child and effort roll-up.             |
| A1                              | `closed: {at, position}`         | First `ItemClosed`                                            | Historical closure/unverified scope exit.                   |
| A1                              | `cancelled: {at, position}`      | First `ItemCancelled`                                         | Non-delivery withdrawal.                                    |
| A1                              | `deleted: {at, position}`        | First `ItemDeleted`                                           | Scope exit preserved after deletion.                        |
| A2 `analytics-work-conclusions` | Key `workflowInstanceId`         | Typed workflow stream ID                                      | Associate lifecycle facts and run effort.                   |
| A2                              | `workItemId`                     | `InstanceStarted`                                             | Work/root join.                                             |
| A2                              | `workflowName`                   | `InstanceStarted`                                             | Delivery-workflow grouping.                                 |
| A2                              | `primary`                        | Primary/child start union                                     | Exclude watch-child conclusions from root delivery.         |
| A2                              | `startedPosition`                | First `InstanceStarted` global position                       | Stable first-primary association.                           |
| A2                              | `workConclusion: {at, position}` | First `InstanceCompleted` with explicit `concludesWork: true` | Verified completion cohort and elapsed boundary.            |

Absent facts remain absent. Analytics owns both rebuildable projections;
Bootstrap registers them. Operational modules provide their public typed events
without depending on Analytics. No run ledger, cost-total projection or wait/
intervention history is added here.

## Technical clarifications to carry into implementation

- Identify additional runs once per activation within the selected start cohort,
  then attribute each additional Run ID to its own dimension row. If a retry
  changes model, that later model receives its extra-run count. Distinct
  activation counts can overlap between model rows and must not be summed as
  unique activations. This makes extra-run counts reconcile without confusing
  them with a complete historical retry rate.
- Unknown ancestry/association cannot be silently removed to make a delivery
  look fully measured. Surface an exclusion/coverage status instead.
- A present invalid cache counter makes a root's token-unit observation invalid;
  an absent optional counter remains disclosed unreported coverage. This is
  stronger than merely summing whatever fields happen to exist.
- A single response uses one materialized population. Checkpoint/freshness
  metadata does not promise a transactionally frozen historical snapshot.
- D4 needs a typed owned-fact reader: the existing public reader drops row
  ownership when merging facts globally. Preserve earliest selection positions
  and root workflow ownership, then join to delivery workflow. Do not parse
  opaque cohort/child keys or assume nested reservation stream ownership is
  the executing workflow.
- Initial backfill readiness must use a Bootstrap-owned completion/high-water
  signal. The existing nonzero-checkpoint/1,000-event lag allowance is not proof
  that a new model's opening balance has finished its first rebuild. This adds
  no domain fields to A1/A2.

These clarify implementation behavior. Any audit finding that changes a metric
or requires another stored field must be incorporated into this packet before
the review gate is treated as satisfied.

## Review and next steps

- [ ] Jon approves or revises the two audited corrections above.
- [ ] Any required specification correction is recorded before implementation.
- [ ] Close #1117 only after explicit approval; documentation merge is not signoff.

After approval, [#1118](https://github.com/atolis-hq/wake/issues/1118) prepares the
working visual slice for desktop/mobile review, and
[#1121](https://github.com/atolis-hq/wake/issues/1121) can independently build the
backend fact projections. The remaining issue sequence and native dependencies
are indexed on #1117. All tickets remain unassigned; implementation tickets have
the `dark-factory` label only. Visual approval gates the repeated UI work.

The visual review should judge hierarchy/density, summary labels, chart/table
legibility, coverage treatment, controls and mobile behavior using a browser
preview with both maintained data and typed edge-case fixtures. Full Delivery
interpretation and final release acceptance have their own later review gates.
