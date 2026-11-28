import { useQuery } from '@tanstack/react-query';
import { type KeyboardEvent, useState } from 'react';
import { useSearchParams } from 'react-router';
import { useApiClient } from '../../api/context.js';
import { queryKeys } from '../../api/query-keys.js';
import { refreshPolicy } from '../../api/refresh-policy.js';
import {
  Button,
  EmptyState,
  ErrorState,
  JsonViewer,
  LoadingState,
  PageHeader,
  Panel,
} from '../../components/primitives.js';
import { ConnectionsPage } from '../connections/connections.js';
import styles from '../features.module.css';
import { WorkflowDiagramView } from '../workflow-diagram/workflow-diagram.js';

export function ConfigurationPage() {
  const client = useApiClient();
  const [params] = useSearchParams();
  const [tab, setTab] = useState<
    'configuration' | 'commands' | 'webhooks' | 'workflows' | 'connections'
  >(params.get('tab') === 'connections' ? 'connections' : 'configuration');
  const configurationQuery = useQuery({
    queryKey: queryKeys.system.configuration,
    queryFn: ({ signal }) => client.system.configuration(signal),
    refetchInterval: refreshPolicy.configuration,
  });
  const commandsQuery = useQuery({
    queryKey: queryKeys.system.commands,
    queryFn: ({ signal }) => client.system.commands(signal),
    refetchInterval: refreshPolicy.commands,
    enabled: tab === 'commands',
  });
  const workflowDiagramsQuery = useQuery({
    queryKey: queryKeys.workflowDiagrams.get(),
    queryFn: ({ signal }) => client.workflowDiagrams.get(undefined, signal),
    refetchInterval: refreshPolicy.workflowDiagrams,
    enabled: tab === 'workflows',
  });
  const webhooksQuery = useQuery({
    queryKey: queryKeys.system.webhooks,
    queryFn: ({ signal }) => client.system.webhooks(signal),
    refetchInterval: refreshPolicy.webhooks,
    enabled: tab === 'webhooks',
  });
  const navigateTabs = (event: KeyboardEvent<HTMLButtonElement>) => {
    const tabs = Array.from(
      event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? [],
    );
    const currentIndex = tabs.indexOf(event.currentTarget);
    if (currentIndex < 0) return;
    const nextIndex =
      event.key === 'ArrowRight'
        ? (currentIndex + 1) % tabs.length
        : event.key === 'ArrowLeft'
          ? (currentIndex - 1 + tabs.length) % tabs.length
          : undefined;
    if (nextIndex === undefined) return;
    event.preventDefault();
    const nextTab = tabs[nextIndex];
    if (nextTab === undefined) return;
    setTab(nextTab.dataset.tab as typeof tab);
    nextTab.focus();
  };
  const refreshControls = (
    <PageHeader
      actions={
        <Button
          type="button"
          variant="secondary"
          onClick={() =>
            void (tab === 'commands'
              ? commandsQuery.refetch()
              : tab === 'workflows'
                ? workflowDiagramsQuery.refetch()
                : tab === 'webhooks'
                  ? webhooksQuery.refetch()
                  : configurationQuery.refetch())
          }
        >
          Refresh{' '}
          {tab === 'commands'
            ? 'commands'
            : tab === 'workflows'
              ? 'workflows'
              : tab === 'webhooks'
                ? 'webhooks'
                : 'configuration'}
        </Button>
      }
    />
  );
  return (
    <>
      <div className={styles.tabs} role="tablist" aria-label="Configuration sections">
        <button
          type="button"
          role="tab"
          data-tab="configuration"
          id="configuration-tab"
          aria-controls="configuration-panel"
          aria-selected={tab === 'configuration'}
          tabIndex={tab === 'configuration' ? 0 : -1}
          onKeyDown={navigateTabs}
          onClick={() => setTab('configuration')}
        >
          Configuration
        </button>
        <button
          type="button"
          role="tab"
          data-tab="commands"
          id="commands-tab"
          aria-controls="commands-panel"
          aria-selected={tab === 'commands'}
          tabIndex={tab === 'commands' ? 0 : -1}
          onKeyDown={navigateTabs}
          onClick={() => setTab('commands')}
        >
          Commands
        </button>
        <button
          type="button"
          role="tab"
          data-tab="webhooks"
          id="webhooks-tab"
          aria-controls="webhooks-panel"
          aria-selected={tab === 'webhooks'}
          tabIndex={tab === 'webhooks' ? 0 : -1}
          onKeyDown={navigateTabs}
          onClick={() => setTab('webhooks')}
        >
          Webhooks
        </button>
        <button
          type="button"
          role="tab"
          data-tab="workflows"
          id="workflows-tab"
          aria-controls="workflows-panel"
          aria-selected={tab === 'workflows'}
          tabIndex={tab === 'workflows' ? 0 : -1}
          onKeyDown={navigateTabs}
          onClick={() => setTab('workflows')}
        >
          Workflows
        </button>
        <button
          type="button"
          role="tab"
          data-tab="connections"
          id="connections-tab"
          aria-controls="connections-panel"
          aria-selected={tab === 'connections'}
          tabIndex={tab === 'connections' ? 0 : -1}
          onKeyDown={navigateTabs}
          onClick={() => setTab('connections')}
        >
          Connections
        </button>
      </div>
      {tab === 'connections' && (
        <section id="connections-panel" role="tabpanel" aria-labelledby="connections-tab">
          <ConnectionsPage embedded />
        </section>
      )}
      {tab === 'connections' ? null : tab === 'commands' ? (
        <section
          id="commands-panel"
          role="tabpanel"
          aria-labelledby="commands-tab"
          className={styles.tabPanel}
        >
          {refreshControls}
          {commandsQuery.isPending ? (
            <LoadingState label="Loading commands" />
          ) : commandsQuery.error && !commandsQuery.data ? (
            <ErrorState error={commandsQuery.error} retry={() => void commandsQuery.refetch()} />
          ) : (
            commandsQuery.data && (
              <>
                <p>Commands and actions recognized by each configured surface adapter.</p>
                {commandsQuery.data.data.adapters.length === 0 ? (
                  <EmptyState>No adapters expose commands</EmptyState>
                ) : (
                  commandsQuery.data.data.adapters.map((adapter) => (
                    <Panel key={adapter.adapter}>
                      <h2>{adapter.adapter}</h2>
                      {adapter.commands.length === 0 ? (
                        <EmptyState>No commands</EmptyState>
                      ) : (
                        <ul>
                          {adapter.commands.map((command) => (
                            <li key={command.syntax}>
                              <code>{command.syntax}</code>
                            </li>
                          ))}
                        </ul>
                      )}
                    </Panel>
                  ))
                )}
              </>
            )
          )}
        </section>
      ) : tab === 'webhooks' ? (
        <section
          id="webhooks-panel"
          role="tabpanel"
          aria-labelledby="webhooks-tab"
          className={styles.tabPanel}
        >
          {refreshControls}
          {webhooksQuery.isPending ? (
            <LoadingState label="Loading webhook setup instructions" />
          ) : webhooksQuery.error && !webhooksQuery.data ? (
            <ErrorState error={webhooksQuery.error} retry={() => void webhooksQuery.refetch()} />
          ) : webhooksQuery.data?.data.adapters.length === 0 ? (
            <EmptyState>No webhook-enabled adapters are configured</EmptyState>
          ) : (
            webhooksQuery.data?.data.adapters.flatMap((adapter) =>
              adapter.hooks.map((hook) => (
                <Panel key={`${adapter.adapter}:${hook.scope}`}>
                  <h2>{hook.scope}</h2>
                  <p>
                    Configure this webhook manually in {adapter.provider} when Wake cannot manage
                    it.
                  </p>
                  <p>
                    Payload URL: <code>{hook.endpoint}</code>
                  </p>
                  <p>
                    Content type: <code>application/json</code>
                  </p>
                  <p>
                    Events: <code>{hook.events.join(', ')}</code>
                  </p>
                  <p>
                    Signing secret: <code>{hook.secret}</code>
                  </p>
                </Panel>
              )),
            )
          )}
        </section>
      ) : tab === 'workflows' ? (
        <section
          id="workflows-panel"
          role="tabpanel"
          aria-labelledby="workflows-tab"
          className={styles.tabPanel}
        >
          {refreshControls}
          {workflowDiagramsQuery.isPending ? (
            <LoadingState label="Loading workflows" />
          ) : workflowDiagramsQuery.error && !workflowDiagramsQuery.data ? (
            <ErrorState
              error={workflowDiagramsQuery.error}
              retry={() => void workflowDiagramsQuery.refetch()}
            />
          ) : workflowDiagramsQuery.data?.data.diagrams.length === 0 ? (
            <EmptyState>No workflows are configured</EmptyState>
          ) : (
            workflowDiagramsQuery.data?.data.diagrams.map((diagram) => (
              <section aria-labelledby={`workflow-${diagram.id}`} key={diagram.id}>
                <h2 id={`workflow-${diagram.id}`}>{diagram.label}</h2>
                <WorkflowDiagramView diagram={diagram} />
              </section>
            ))
          )}
        </section>
      ) : (
        <section
          id="configuration-panel"
          role="tabpanel"
          aria-labelledby="configuration-tab"
          className={styles.tabPanel}
        >
          {refreshControls}
          {configurationQuery.isPending ? (
            <LoadingState label="Loading redacted configuration" />
          ) : configurationQuery.error && !configurationQuery.data ? (
            <ErrorState
              error={configurationQuery.error}
              retry={() => void configurationQuery.refetch()}
            />
          ) : (
            configurationQuery.data && (
              <Panel>
                <p>Read-only effective configuration. Secrets are redacted by Wake.</p>
                <JsonViewer value={configurationQuery.data.data.configuration} />
              </Panel>
            )
          )}
        </section>
      )}
    </>
  );
}
