import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ConnectionStatusValue, SetupPhaseValue } from '../../../../api/contracts/connections.js';
import { useApiClient } from '../../api/context.js';
import {
  Button,
  ErrorState,
  LoadingState,
  PageHeader,
  Panel,
  StatusBadge,
} from '../../components/primitives.js';

const active = (phase?: string) =>
  phase === SetupPhaseValue.Starting ||
  phase === SetupPhaseValue.AwaitingApproval ||
  phase === SetupPhaseValue.Configuring ||
  phase === SetupPhaseValue.Verifying;

const phaseLabels = {
  [SetupPhaseValue.Starting]: 'Starting login',
  [SetupPhaseValue.AwaitingApproval]: 'Waiting for your approval',
  [SetupPhaseValue.Configuring]: 'Finishing setup',
  [SetupPhaseValue.Verifying]: 'Verifying connection',
  [SetupPhaseValue.Succeeded]: 'Setup complete',
  [SetupPhaseValue.Failed]: 'Setup failed',
  [SetupPhaseValue.Cancelled]: 'Setup cancelled',
  [SetupPhaseValue.TimedOut]: 'Setup timed out',
};

export function ConnectionsPage() {
  const client = useApiClient();
  const cache = useQueryClient();
  const key = ['connections'];
  const connections = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => client.connections.list(signal),
    refetchInterval: (query) =>
      query.state.data?.data.some((item) => active(item.session?.phase)) ? 1000 : false,
    gcTime: 0,
  });
  const command = useMutation({
    mutationFn: async (input: { id: string; action: 'check' | 'connect' | 'cancel' }) => {
      const requestId = crypto.randomUUID();
      if (input.action === 'check') await client.connections.check(input.id, requestId);
      else if (input.action === 'connect') await client.connections.connect(input.id, requestId);
      else await client.connections.cancel(input.id, requestId);
    },
    onSettled: () => cache.invalidateQueries({ queryKey: key }),
  });
  return (
    <>
      <PageHeader title="Connections" />
      <p>Connect tools in the environment where Wake runs. GitHub CLI setup is available first.</p>
      <p>
        Server restarts interrupt setup sessions. Check the connection before starting again. Runner
        resume is a separate action.
      </p>
      <p>
        GitHub integrations that loaded credentials at startup may need a Wake restart after
        reconnecting.
      </p>
      {connections.isPending && <LoadingState label="Loading connections" />}
      {connections.error && (
        <ErrorState error={connections.error} retry={() => void connections.refetch()} />
      )}
      {command.error && <ErrorState error={command.error} />}
      {connections.data?.data.map((connection) => {
        const session = connection.session;
        const running = active(session?.phase);
        const disabled = command.isPending || running;
        return (
          <Panel key={connection.id} labelledBy={`connection-${connection.id}`}>
            <h2 id={`connection-${connection.id}`}>{connection.label}</h2>
            <p>{connection.environment}</p>
            <StatusBadge
              tone={
                connection.check.status === ConnectionStatusValue.Authenticated ? 'good' : 'neutral'
              }
            >
              {connection.check.status}
            </StatusBadge>
            {connection.check.account && (
              <p>
                Signed in as <strong>{connection.check.account}</strong>
              </p>
            )}
            <p>{connection.check.detail}</p>
            {connection.setupDetail && <p>{connection.setupDetail}</p>}
            <p>
              <Button
                disabled={disabled}
                onClick={() => command.mutate({ id: connection.id, action: 'check' })}
              >
                Check connection
              </Button>{' '}
              <Button
                disabled={disabled || !connection.canConnect}
                onClick={() => command.mutate({ id: connection.id, action: 'connect' })}
              >
                {connection.check.status === ConnectionStatusValue.Authenticated
                  ? 'Reconnect'
                  : 'Connect'}
              </Button>
            </p>
            {session && (
              <div role="status" aria-live="polite">
                <p>{phaseLabels[session.phase]}</p>
                {session.detail && <p>{session.detail}</p>}
                {running && session.challenge && (
                  <>
                    <p>
                      Open{' '}
                      <a href={session.challenge.url} target="_blank" rel="noopener noreferrer">
                        GitHub device approval
                      </a>{' '}
                      and enter:
                    </p>
                    <p>
                      <strong>{session.challenge.code}</strong>
                    </p>
                    <p>You can leave this page and return while approval is pending.</p>
                  </>
                )}
                {running && (
                  <Button
                    variant="secondary"
                    disabled={command.isPending}
                    onClick={() => command.mutate({ id: session.id, action: 'cancel' })}
                  >
                    Cancel setup
                  </Button>
                )}
              </div>
            )}
          </Panel>
        );
      })}
    </>
  );
}
