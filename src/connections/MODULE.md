# connections

## Purpose
Operator setup sessions for external CLI credentials.

## Owns
Provider-neutral setup ports, bounded session lifecycle, cancellation and concurrency policy.

## Does not own
Activity execution, provider protocols, credentials or HTTP presentation.

## Invariants
Setup sessions are volatile operational state. Credentials and raw process output never enter public session state or the event journal. A credential-store lease is held until setup processes settle.

## Public contracts
`index.ts` is the only public entry. Bootstrap registers concrete adapters and lock ports.

## Failure and recovery
Browser disconnect does not cancel setup. Server restart loses sessions; operators check current authentication before starting again. No login is replayed automatically.

## Extension rules
Providers implement ConnectionSetupAdapter; activity runners retain their existing execution contract.
