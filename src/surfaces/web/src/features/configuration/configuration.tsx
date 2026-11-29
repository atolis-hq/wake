import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { useApiClient } from '../../api/context.js';
import { queryKeys } from '../../api/query-keys.js';
import { refreshPolicy } from '../../api/refresh-policy.js';
import {
  Button,
  EmptyState,
  ErrorState,
  LoadingState,
  PageHeader,
} from '../../components/primitives.js';
import {
  CardGrid,
  CopyValue,
  DescriptionList,
  Disclosure,
  Hint,
  JsonView,
  ResourceCard,
  Section,
  TabPanel,
  Tabs,
  TokenList,
} from '../../components/ui/index.js';
import { ConnectionsPage } from '../connections/connections.js';
import { WorkflowList } from '../workflows/workflows.js';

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
  const workflowsQuery = useQuery({
    queryKey: queryKeys.workflows.list,
    queryFn: ({ signal }) => client.workflows.list(signal),
    refetchInterval: refreshPolicy.configuration,
    enabled: tab === 'workflows',
  });
  const webhooksQuery = useQuery({
    queryKey: queryKeys.system.webhooks,
    queryFn: ({ signal }) => client.system.webhooks(signal),
    refetchInterval: refreshPolicy.webhooks,
    enabled: tab === 'webhooks',
  });
  const refreshControls = (
    <PageHeader
      {...(tab === 'configuration'
        ? {
            title: 'Configuration',
            description:
              'Effective configuration as Wake loaded it (read-only), plus commands, webhooks, workflows and connections.',
          }
        : {})}
      actions={
        <Button
          type="button"
          variant="secondary"
          onClick={() =>
            void (tab === 'commands'
              ? commandsQuery.refetch()
              : tab === 'workflows'
                ? workflowsQuery.refetch()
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
    <Tabs
      label="Configuration sections"
      value={tab}
      onValueChange={(next) => setTab(next as typeof tab)}
      tabs={[
        { id: 'configuration', label: 'Configuration' },
        { id: 'commands', label: 'Commands' },
        { id: 'webhooks', label: 'Webhooks' },
        { id: 'workflows', label: 'Workflows' },
        { id: 'connections', label: 'Connections' },
      ]}
    >
      {tab === 'connections' && (
        <TabPanel id="connections">
          <ConnectionsPage embedded />
        </TabPanel>
      )}
      {tab === 'connections' ? null : tab === 'commands' ? (
        <TabPanel id="commands">
          {refreshControls}
          {commandsQuery.isPending ? (
            <LoadingState label="Loading commands" />
          ) : commandsQuery.error && !commandsQuery.data ? (
            <ErrorState error={commandsQuery.error} retry={() => void commandsQuery.refetch()} />
          ) : (
            commandsQuery.data && (
              <>
                <Hint>Commands and actions recognized by each configured surface adapter.</Hint>
                {commandsQuery.data.data.adapters.length === 0 ? (
                  <EmptyState>No adapters expose commands</EmptyState>
                ) : (
                  <CardGrid label="Adapters">
                    {commandsQuery.data.data.adapters.map((adapter) => (
                      <ResourceCard key={adapter.adapter} title={adapter.adapter}>
                        {adapter.commands.length === 0 ? (
                          <Hint>No commands</Hint>
                        ) : (
                          <TokenList items={adapter.commands.map((command) => command.syntax)} />
                        )}
                      </ResourceCard>
                    ))}
                  </CardGrid>
                )}
              </>
            )
          )}
        </TabPanel>
      ) : tab === 'webhooks' ? (
        <TabPanel id="webhooks">
          {refreshControls}
          {webhooksQuery.isPending ? (
            <LoadingState label="Loading webhook setup instructions" />
          ) : webhooksQuery.error && !webhooksQuery.data ? (
            <ErrorState error={webhooksQuery.error} retry={() => void webhooksQuery.refetch()} />
          ) : webhooksQuery.data?.data.adapters.length === 0 ? (
            <EmptyState>No webhook-enabled adapters are configured</EmptyState>
          ) : (
            <CardGrid label="Webhooks">
              {webhooksQuery.data?.data.adapters.flatMap((adapter) =>
                adapter.hooks.map((hook) => (
                  <ResourceCard
                    key={`${adapter.adapter}:${hook.scope}`}
                    title={hook.scope}
                    description={`Configure this webhook manually in ${adapter.provider} when Wake cannot manage it.`}
                  >
                    <DescriptionList
                      items={[
                        {
                          label: 'Payload URL',
                          value: <CopyValue value={hook.endpoint} label="payload URL" />,
                        },
                        { label: 'Content type', value: <code>application/json</code> },
                        { label: 'Events', value: <TokenList items={hook.events} /> },
                        {
                          label: 'Signing secret',
                          value: <CopyValue value={hook.secret} label="signing secret" />,
                        },
                      ]}
                    />
                  </ResourceCard>
                )),
              )}
            </CardGrid>
          )}
        </TabPanel>
      ) : tab === 'workflows' ? (
        <TabPanel id="workflows">
          {refreshControls}
          <WorkflowList />
        </TabPanel>
      ) : (
        <TabPanel id="configuration">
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
              <>
                <Hint>Read-only effective configuration. Secrets are redacted by Wake.</Hint>
                <ConfigurationSections value={configurationQuery.data.data.configuration} />
              </>
            )
          )}
        </TabPanel>
      )}
    </Tabs>
  );
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isPrimitive = (value: unknown) =>
  value === null || ['string', 'number', 'boolean'].includes(typeof value);
const isEmpty = (value: unknown) =>
  isPlainObject(value)
    ? Object.keys(value).length === 0
    : Array.isArray(value) && value.length === 0;

/**
 * Top-level config sections by how much they say: empty or scalar ones collapse into one
 * "defaults" card, flat ones show as facts, and nested ones stay as collapsible JSON.
 */
function ConfigurationSections({ value }: { readonly value: unknown }) {
  if (!isPlainObject(value)) return <JsonView value={value} />;
  const entries = Object.entries(value);
  const trivial = entries.filter(([, section]) => isPrimitive(section) || isEmpty(section));
  const flat = entries.filter(
    ([, section]) =>
      isPlainObject(section) &&
      !isEmpty(section) &&
      Object.values(section).every((entry) => isPrimitive(entry)),
  );
  const nested = entries.filter(
    ([name]) =>
      !trivial.some(([other]) => other === name) && !flat.some(([other]) => other === name),
  );
  return (
    <>
      {trivial.length > 0 && (
        <Section title="Defaults" description="Sections that are unset or hold a single value.">
          <DescriptionList
            items={trivial.map(([name, section]) => ({
              label: name,
              value: isPrimitive(section) ? String(section) : 'not set',
            }))}
          />
        </Section>
      )}
      {flat.map(([name, section]) => (
        <Section key={name} title={name}>
          <DescriptionList
            items={Object.entries(section as Record<string, unknown>).map(([key, entry]) => ({
              label: key,
              value: String(entry),
            }))}
          />
        </Section>
      ))}
      {nested.map(([name, section]) => (
        <Disclosure key={name} title={name}>
          <JsonView value={section} />
        </Disclosure>
      ))}
    </>
  );
}
