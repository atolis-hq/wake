import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useApiClient } from '../../api/context.js';
import { ErrorState, LoadingState, PageHeader } from '../../components/primitives.js';
import { CardGrid, Disclosure, SectionHeader } from '../../components/ui/index.js';
import { ConnectionRow, type ConnectionAction } from './connection-row.js';
import { isSetupRunning } from './setup-panel.js';

export function ConnectionsPage({ embedded = false }: { readonly embedded?: boolean }) {
  const client = useApiClient();
  const cache = useQueryClient();
  const key = ['connections'];
  const connections = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => client.connections.list(signal),
    refetchInterval: (query) =>
      query.state.data?.data.some((item) => isSetupRunning(item.session?.phase)) ? 1000 : false,
    gcTime: 0,
  });
  // Usage is best-effort: a failure here must not break the connections list.
  const usage = useQuery({
    queryKey: ['connections', 'usage'],
    queryFn: ({ signal }) => client.runnerUsage.list(signal),
    retry: false,
    gcTime: 0,
  });
  const command = useMutation({
    mutationFn: async (input: ConnectionAction) => {
      const requestId = crypto.randomUUID();
      if (input.action === 'check') await client.connections.check(input.id, requestId);
      else if (input.action === 'connect') await client.connections.connect(input.id, requestId);
      else if (input.action === 'submit')
        await client.connections.submitCode(input.id, requestId, input.value);
      else await client.connections.cancel(input.id, requestId);
    },
    onSettled: () => cache.invalidateQueries({ queryKey: key }),
  });
  return (
    <>
      {!embedded && <PageHeader title="Connections" />}
      {connections.isPending && <LoadingState label="Loading connections" />}
      {connections.error && (
        <ErrorState error={connections.error} retry={() => void connections.refetch()} />
      )}
      {command.error && <ErrorState error={command.error} />}
      {connections.data && (
        <>
          <SectionHeader
            title="Tool accounts"
            description="Credentials are stored in the environment where Wake runs."
          />
          <CardGrid label="Tool accounts">
            {connections.data.data.map((connection) => (
              <ConnectionRow
                key={connection.id}
                connection={connection}
                usage={usage.data?.data.find((item) => item.connectionId === connection.id)}
                pending={command.isPending}
                command={(input) => command.mutate(input)}
              />
            ))}
          </CardGrid>
        </>
      )}
      <Disclosure title="How connection setup works">
        <p>
          Wake starts the tool’s login process and presents its sign-in link and, when needed, a
          one-time code here. Finish signing in on the provider’s website; Wake then configures and
          verifies the connection.
        </p>
        <p>
          Refreshing this page keeps setup running. If Wake restarts during setup, check the
          connection before trying again. Resuming a paused runner is a separate action.
        </p>
      </Disclosure>
    </>
  );
}
