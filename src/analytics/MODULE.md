# analytics

## Purpose
Read-side metric policy for aggregate dashboards, separate from operational domains
and legacy reports.

## Owns
Workflow performance preview queries, outcome classification, rolling windows,
UTC bucket alignment, and presence-aware measurement coverage.

## Does not own
Events, projections, runners, workflow transitions, storage adapters or UI formatting.

## Public contracts
`index.ts` exports the typed query and result. Inputs are one materialized population
of maintained Run and workflow views and public activity descriptors. Bootstrap
shares these across independent panel requests with the same absolute end time,
retaining at most two extracted populations for five seconds, and supplies scoped
checkpoint metadata/readiness. Raw projection wrappers/event arrays are not cached.
API contracts re-export types only, preserving browser-safe imports.

## Invariants
Run preparation start selects a half-open rolling cohort. Every panel uses the
same population and outcome allowlist; Integrated remains separate from Done.
Measurements exclude missing, invalid and negative values, while explicit zero
contributes. Retained normalized token categories disclose independent coverage.
No query reads the journal, catches up models, writes facts or creates projections.
In-memory processing yields and checks cancellation in bounded batches. Each panel
computes its own product; outcomes skip resource measurements and stage grouping.
One panel's cancellation never cancels another's shared materialization.

## Preview boundary
W1 and W3 plus a representative workflow/stage/activity W2 table only. No Delivery,
Usage, operational snapshots, additional-attempt signal or other W2 dimensions.
Existing reports retain their historical semantics.
