# surfaces

## Purpose
CLI, MCP transport, API, and UI presentation over public applications and views.
## Owns
Command parsing, MCP/HTTP presentation, UI data, authorization, and formatting.
## Does not own
Stores, adapter clients, domain policy, or composition.
## Invariants
Cross-domain responses nest domains and surfaces do not write state directly.
## Public contracts
`index.ts` is the only public entry. The API exposes live runner usage at
`GET /api/v1/runners/usage` and `POST /api/v1/runners/usage/commands/refresh`
through the optional `runnerUsage` application; readings are not events.
`GET /api/v1/observability/dashboards/workflows` exposes the Workflow review preview
through the optional `observability.dashboards` application. Validated optional
`panel` selects an independent typed product; contract exports are browser safe.
## Configuration
Owns `surfaces`.
## Relations and events
Defines no canonical event or relation semantics.
## Failure and recovery
Returns explicit authorization, validation, and conflict results.
## Extension rules
Call public applications and views only.
## Scenarios
E2E-SURFACE-001, E2E-OPS-001.
