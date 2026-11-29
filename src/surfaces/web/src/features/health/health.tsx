import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { HealthResponse } from '../../../../api/contracts/index.js';
import { useApiClient } from '../../api/context.js';
import { queryKeys } from '../../api/query-keys.js';
import { refreshPolicy } from '../../api/refresh-policy.js';
import {
  Button,
  EmptyState,
  ErrorState,
  LoadingState,
  PageHeader,
  StatusBadge,
} from '../../components/primitives.js';
import {
  CardGrid,
  DescriptionList,
  Disclosure,
  Hint,
  ItemList,
  ItemRow,
  ResourceCard,
  SectionHeader,
  TabPanel,
  Tabs,
} from '../../components/ui/index.js';

export function HealthPage() {
  const client = useApiClient();
  const [tab, setTab] = useState<'overview' | 'adapters' | 'runners' | 'maintenance'>('overview');
  const tabs = [
    { id: 'overview', label: 'Overview' },
    { id: 'adapters', label: 'Adapter health' },
    { id: 'runners', label: 'Runner availability' },
    { id: 'maintenance', label: 'Maintenance recovery' },
  ] as const;
  const cache = useQueryClient();
  const health = useQuery({
    queryKey: queryKeys.system.health,
    queryFn: ({ signal }) => client.system.health(signal),
    refetchInterval: refreshPolicy.health,
  });
  const runners = useQuery({
    queryKey: queryKeys.execution.runners,
    queryFn: ({ signal }) => client.execution.runners(signal),
    refetchInterval: refreshPolicy.runners,
  });
  const controlPlane = useQuery({
    queryKey: queryKeys.controlPlane.status,
    queryFn: ({ signal }) => client.controlPlane.status(signal),
    refetchInterval: refreshPolicy.status,
  });
  const clearMaintenance = useMutation({
    mutationKey: ['control-plane', 'clear-maintenance'],
    mutationFn: (attemptId: string) =>
      client.controlPlane.clearMaintenance(attemptId, crypto.randomUUID()),
    onSuccess: () => {
      void cache.invalidateQueries({ queryKey: queryKeys.controlPlane.status });
      void cache.invalidateQueries({ queryKey: queryKeys.system.health });
    },
  });
  const toggleRunner = async (runnerId: string, paused: boolean) => {
    const idempotencyKey = crypto.randomUUID();
    if (paused) await client.execution.unpauseRunner(runnerId, idempotencyKey);
    else await client.execution.pauseRunner(runnerId, idempotencyKey);
    await runners.refetch();
  };
  return (
    <Tabs
      label="Health sections"
      value={tab}
      onValueChange={(next) => setTab(next as typeof tab)}
      tabs={tabs}
    >
      <TabPanel id={tab}>
        <PageHeader
          {...(tab === 'overview'
            ? {
                title: 'Health',
                description: 'System checks, adapters, runners and maintenance state.',
              }
            : {})}
          actions={
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                void health.refetch();
                void runners.refetch();
                void controlPlane.refetch();
              }}
            >
              Refresh health
            </Button>
          }
        />
        {tab === 'overview' && (
          <>
            {health.isPending ? (
              <LoadingState label="Checking health" />
            ) : health.error && !health.data ? (
              <ErrorState error={health.error} retry={() => void health.refetch()} />
            ) : (
              health.data && <HealthOverview health={health.data.data} />
            )}
          </>
        )}
        {tab === 'maintenance' && (
          <>
            {controlPlane.isPending ? (
              <LoadingState label="Checking maintenance" />
            ) : controlPlane.error && !controlPlane.data ? (
              <ErrorState error={controlPlane.error} retry={() => void controlPlane.refetch()} />
            ) : controlPlane.data?.data.maintenanceLease ? (
              <>
                <SectionHeader
                  title="Maintenance recovery"
                  description="State of the self-update maintenance lease."
                />
                <DescriptionList
                  status={
                    <StatusBadge
                      tone={
                        controlPlane.data.data.maintenanceLease.phase === 'failed'
                          ? 'bad'
                          : 'warning'
                      }
                    >
                      {controlPlane.data.data.maintenanceLease.phase}
                    </StatusBadge>
                  }
                  items={[
                    { label: 'Started', value: controlPlane.data.data.maintenanceLease.startedAt },
                    ...(controlPlane.data.data.maintenanceLease.failure
                      ? [
                          {
                            label: 'Failure',
                            value: controlPlane.data.data.maintenanceLease.failure,
                          },
                        ]
                      : []),
                  ]}
                />
                {controlPlane.data.data.maintenanceLease.failure ? null : (
                  <EmptyState>No maintenance lease</EmptyState>
                )}
                {controlPlane.data.data.maintenanceLease.phase === 'failed' ? (
                  <div>
                    <Button
                      type="button"
                      disabled={clearMaintenance.isPending}
                      onClick={() => {
                        if (
                          !window.confirm(
                            'Clear this failed maintenance lease? This immediately resumes intake and dispatch. Confirm the update attempt is abandoned.',
                          )
                        )
                          return;
                        clearMaintenance.mutate(
                          controlPlane.data!.data.maintenanceLease!.attemptId,
                        );
                      }}
                    >
                      Clear failed maintenance
                    </Button>
                  </div>
                ) : (
                  <Hint>Maintenance is active and cannot be cleared until the update fails.</Hint>
                )}
              </>
            ) : (
              <EmptyState>No maintenance lease</EmptyState>
            )}
          </>
        )}
        {tab === 'adapters' && (
          <>
            <SectionHeader
              title="Adapter health"
              description="Polling and delivery checks per adapter, scope and channel."
            />
            {health.isPending ? (
              <LoadingState label="Checking adapters" />
            ) : health.error && !health.data ? (
              <ErrorState error={health.error} retry={() => void health.refetch()} />
            ) : health.data && (health.data.data.adapters?.length ?? 0) === 0 ? (
              <EmptyState>No adapter health reported</EmptyState>
            ) : (
              health.data && (
                <CardGrid label="Adapter health">
                  {health.data.data.adapters!.map((check) => (
                    <ResourceCard
                      key={`${check.adapter}:${check.scope}:${check.channel}`}
                      title={`${check.scope} · ${check.channel}`}
                      status={{
                        label: check.status,
                        tone: check.status === 'ok' ? 'good' : 'warning',
                      }}
                      meta={[
                        { label: 'Adapter', value: check.adapter },
                        { label: 'Successes', value: check.successCount },
                        { label: 'Failures', value: check.failureCount },
                      ]}
                      details={check.detail}
                    />
                  ))}
                </CardGrid>
              )
            )}
          </>
        )}
        {tab === 'runners' && (
          <>
            <SectionHeader
              title="Runner availability"
              description="Agent CLIs Wake can dispatch to. Pause one to stop new work reaching it."
            />
            <Hint>
              Sampled independently of the Health snapshot; runner availability does not affect
              overall Health status.
              {runners.data && (
                <>
                  {' '}
                  Last sampled:{' '}
                  <time dateTime={runners.data.meta.asOf}>
                    {new Date(runners.data.meta.asOf).toLocaleString()}
                  </time>
                </>
              )}
            </Hint>
            {runners.isPending ? (
              <LoadingState label="Loading runners" />
            ) : runners.error && !runners.data ? (
              <ErrorState error={runners.error} retry={() => void runners.refetch()} />
            ) : (runners.data?.items.length ?? 0) === 0 ? (
              <EmptyState>No runners configured</EmptyState>
            ) : (
              <CardGrid label="Runner availability">
                {runners.data!.items.map((runner) => (
                  <ResourceCard
                    key={runner.runnerId}
                    title={runner.runnerId}
                    status={{ label: runner.status, tone: runner.available ? 'good' : 'warning' }}
                    description={runner.detail ?? undefined}
                    actions={
                      runner.available
                        ? [
                            {
                              label: 'Pause',
                              onSelect: () => void toggleRunner(runner.runnerId, false),
                            },
                          ]
                        : []
                    }
                    footer={
                      runner.available ? undefined : (
                        <div>
                          <Button
                            type="button"
                            onClick={() => void toggleRunner(runner.runnerId, true)}
                          >
                            Unpause
                          </Button>
                        </div>
                      )
                    }
                  />
                ))}
              </CardGrid>
            )}
          </>
        )}
      </TabPanel>
    </Tabs>
  );
}

function HealthOverview({ health }: { readonly health: HealthResponse }) {
  const checks = health.checks ?? [];
  const healthy = checks.filter((check) => check.status === 'ok');
  const degraded = checks.filter((check) => check.status === 'degraded');
  const orderedChecks = [...degraded, ...healthy];
  return (
    <>
      <DescriptionList
        status={
          <StatusBadge tone={health.status === 'ok' ? 'good' : 'warning'}>
            Wake {health.status}
          </StatusBadge>
        }
        items={[
          { label: 'Version', value: health.version },
          {
            label: 'Health snapshot',
            value: (
              <time dateTime={health.checkedAt}>{new Date(health.checkedAt).toLocaleString()}</time>
            ),
          },
        ]}
      />
      <Hint>
        Overall status includes the system and adapter checks in this snapshot. Adapter checks
        reflect their latest operation; recovery appears after a successful operation. Runner
        availability is sampled separately and does not affect overall status.
      </Hint>
      <SectionHeader title="Adapter checks" />
      {(health.adapters?.length ?? 0) === 0 ? (
        <EmptyState>No adapter health reported</EmptyState>
      ) : (
        <ItemList label="Adapter checks">
          {[...(health.adapters ?? [])]
            .sort((a, b) => Number(b.status === 'degraded') - Number(a.status === 'degraded'))
            .map((check) => (
              <ItemRow
                key={`${check.adapter}:${check.scope}:${check.channel}`}
                title={`${check.adapter} · ${check.scope} · ${check.channel}`}
                meta={check.detail && <span>{check.detail}</span>}
                actions={
                  <StatusBadge tone={check.status === 'ok' ? 'good' : 'warning'}>
                    {check.status === 'degraded' ? 'Needs attention' : check.status}
                  </StatusBadge>
                }
              />
            ))}
        </ItemList>
      )}
      <SectionHeader
        title="System checks"
        description={
          degraded.length > 0
            ? `${degraded.length} need attention`
            : 'Everything Wake monitors about itself.'
        }
      />
      {orderedChecks.length === 0 ? (
        <EmptyState>No health checks reported</EmptyState>
      ) : (
        <>
          {degraded.length > 0 && (
            <ItemList label="Checks needing attention">
              {degraded.map((check) => (
                <ItemRow
                  key={check.name}
                  title={check.name}
                  meta={check.detail && <span>{check.detail}</span>}
                  actions={<StatusBadge tone="warning">Needs attention</StatusBadge>}
                />
              ))}
            </ItemList>
          )}
          <Disclosure title={`${healthy.length} healthy`} defaultOpen={degraded.length === 0}>
            <ItemList label="Healthy checks">
              {healthy.map((check) => (
                <ItemRow
                  key={check.name}
                  title={check.name}
                  meta={check.detail && <span>{check.detail}</span>}
                  actions={<StatusBadge tone="good">Healthy</StatusBadge>}
                />
              ))}
            </ItemList>
          </Disclosure>
        </>
      )}
    </>
  );
}
