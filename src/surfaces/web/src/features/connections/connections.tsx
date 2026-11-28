import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useApiClient } from '../../api/context.js';
import { ErrorState, LoadingState, PageHeader } from '../../components/primitives.js';
import { ConnectionRow, type ConnectionAction } from './connection-row.js';
import styles from './connections.module.css';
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
    <div className={styles.page}>
      {!embedded && <PageHeader title="Connections" />}
      <p className={styles.intro} data-embedded={embedded}>
        Manage the accounts Wake uses to access your tools.
      </p>
      {connections.isPending && <LoadingState label="Loading connections" />}
      {connections.error && (
        <ErrorState error={connections.error} retry={() => void connections.refetch()} />
      )}
      {command.error && <ErrorState error={command.error} />}
      {connections.data && (
        <section className={styles.settings} aria-labelledby="tool-accounts-heading">
          <header className={styles.sectionHeader}>
            <div>
              <h2 id="tool-accounts-heading">Tool accounts</h2>
              <p>Credentials are stored in the environment where Wake runs.</p>
            </div>
            <span className={styles.count}>{connections.data.data.length} available</span>
          </header>
          <div className={styles.columns} aria-hidden="true">
            <span>Tool and environment</span>
            <span>Account</span>
            <span>Status</span>
            <span>Actions</span>
          </div>
          <ul className={styles.list}>
            {connections.data.data.map((connection) => (
              <ConnectionRow
                key={connection.id}
                connection={connection}
                usage={usage.data?.data.find((item) => item.connectionId === connection.id)}
                pending={command.isPending}
                command={(input) => command.mutate(input)}
              />
            ))}
          </ul>
        </section>
      )}
      <details className={styles.help}>
        <summary>How connection setup works</summary>
        <p>
          Wake starts the tool’s login process and presents its sign-in link and, when needed, a
          one-time code here. Finish signing in on the provider’s website; Wake then configures and
          verifies the connection.
        </p>
        <p>
          Refreshing this page keeps setup running. If Wake restarts during setup, check the
          connection before trying again. Resuming a paused runner is a separate action.
        </p>
      </details>
    </div>
  );
}
