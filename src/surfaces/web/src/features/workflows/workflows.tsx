import { useQuery } from '@tanstack/react-query';
import { Link, useParams, useSearchParams } from 'react-router';
import type {
  WorkflowDetailResponse,
  WorkflowSummariesResponse,
} from '../../../../api/contracts/index.js';
import { useApiClient } from '../../api/context.js';
import { queryKeys } from '../../api/query-keys.js';
import { refreshPolicy } from '../../api/refresh-policy.js';
import {
  EmptyState,
  ErrorState,
  LoadingState,
  PageHeader,
  StatusBadge,
} from '../../components/primitives.js';
import {
  CardGrid,
  DescriptionList,
  DetailHeader,
  Hint,
  ItemList,
  ItemRow,
  ResourceCard,
  Section,
  SectionHeader,
  TabPanel,
  Tabs,
} from '../../components/ui/index.js';
import { WorkflowDiagramView } from '../workflow-diagram/workflow-diagram.js';

const workflowPath = (name: string) => `/workflows/${encodeURIComponent(name)}`;

const ROLE_GROUPS = [
  { role: 'root', title: 'Root workflows', description: 'Started by work items and triggers.' },
  {
    role: 'child',
    title: 'Child workflows',
    description: 'Reusable workflows delegated from a root workflow.',
  },
] as const;

/** Name-and-role list only: no diagram, count, or start-condition data is loaded here. */
export function WorkflowList() {
  const client = useApiClient();
  const query = useQuery({
    queryKey: queryKeys.workflows.list,
    queryFn: ({ signal }) => client.workflows.list(signal),
    refetchInterval: refreshPolicy.configuration,
  });
  if (query.isPending) return <LoadingState label="Loading workflows" />;
  if (query.error && !query.data)
    return <ErrorState error={query.error} retry={() => void query.refetch()} />;
  return <WorkflowGroups summaries={query.data!.data} />;
}

export function WorkflowGroups({ summaries }: { readonly summaries: WorkflowSummariesResponse }) {
  if (summaries.workflows.length === 0) return <EmptyState>No workflows are configured</EmptyState>;
  return (
    <>
      {ROLE_GROUPS.map(({ role, title, description }) => {
        const members = summaries.workflows.filter((workflow) => workflow.role === role);
        return (
          <Section key={role} title={title} description={description}>
            {members.length === 0 ? (
              <EmptyState>No {role} workflows</EmptyState>
            ) : (
              <CardGrid label={title}>
                {members.map((workflow) => (
                  <ResourceCard
                    key={workflow.name}
                    to={workflowPath(workflow.name)}
                    title={workflow.name}
                    badges={[{ label: workflow.role }]}
                  />
                ))}
              </CardGrid>
            )}
          </Section>
        );
      })}
    </>
  );
}

export function WorkflowsPage() {
  return (
    <>
      <PageHeader
        title="Workflows"
        description="Process definitions. Root workflows start work; child workflows are delegated."
      />
      <WorkflowList />
    </>
  );
}

export function WorkflowDetail() {
  const { name = '' } = useParams();
  const client = useApiClient();
  const query = useQuery({
    queryKey: queryKeys.workflows.detail(name),
    queryFn: ({ signal }) => client.workflows.detail(name, signal),
    refetchInterval: refreshPolicy.workflowDiagrams,
  });
  if (query.isPending) return <LoadingState label="Loading workflow" />;
  if (query.error && !query.data)
    return <ErrorState error={query.error} retry={() => void query.refetch()} />;
  return <WorkflowDetailView workflow={query.data!.data} />;
}

const WORKFLOW_TABS = ['overview', 'stages', 'started-by', 'instances'] as const;
type WorkflowTab = (typeof WORKFLOW_TABS)[number];
const isWorkflowTab = (value: string | null): value is WorkflowTab =>
  WORKFLOW_TABS.some((tab) => tab === value);

export function WorkflowDetailView({ workflow }: { readonly workflow: WorkflowDetailResponse }) {
  const { definition, startedBy } = workflow;
  const [params, setParams] = useSearchParams();
  const requested = params.get('tab');
  const tab: WorkflowTab = isWorkflowTab(requested) ? requested : 'overview';
  return (
    <Tabs
      label="Workflow sections"
      value={tab}
      onValueChange={(next) =>
        setParams(next === 'overview' ? {} : { tab: next }, { replace: true })
      }
      tabs={[
        { id: 'overview', label: 'Overview' },
        { id: 'stages', label: 'Stages', count: definition.stages.length },
        { id: 'started-by', label: 'Started by' },
        { id: 'instances', label: 'Instances', count: definition.recentInstances.length },
      ]}
    >
      {tab === 'overview' && (
        <DetailHeader
          back={{ to: '/workflows', label: 'All workflows' }}
          title={workflow.name}
          description={`${workflow.role} workflow`}
        />
      )}
      <TabPanel id="overview">
        <Section title="Definition">
          <DescriptionList
            items={[
              { label: 'Entry stage', value: <code>{definition.entry}</code> },
              { label: 'Stages', value: definition.stages.length },
              {
                label: 'Child workflows',
                value:
                  definition.children.length === 0 ? (
                    'None launched'
                  ) : (
                    <>
                      {definition.children.map((child, index) => (
                        <span key={child}>
                          {index > 0 && ', '}
                          <Link to={workflowPath(child)}>{child}</Link>
                        </span>
                      ))}
                    </>
                  ),
              },
              {
                label: 'Warnings',
                value: definition.warnings.length === 0 ? 'None' : definition.warnings.length,
              },
            ]}
          />
          <WorkflowDiagramView diagram={definition.diagram} />
          <Hint>
            Stages marked &ldquo;closes work item&rdquo; contain a route with{' '}
            <code>concludesWork: true</code>.
          </Hint>
        </Section>
        {definition.warnings.length > 0 && (
          <Section
            title="Configuration warnings"
            description="Problems found in this workflow's definition."
          >
            <ItemList label="Configuration warnings">
              {definition.warnings.map((warning) => (
                <ItemRow
                  key={warning}
                  title={warning}
                  actions={<StatusBadge tone="warning">Warning</StatusBadge>}
                />
              ))}
            </ItemList>
          </Section>
        )}
      </TabPanel>
      <TabPanel id="stages">
        <SectionHeader
          title="Stages"
          description="Each stage runs one activity, then routes its outcome to the next stage."
        />
        <CardGrid label="Stages">
          {definition.stages.map((stage) => (
            <ResourceCard
              key={stage.id}
              title={stage.id}
              badges={stage.id === definition.entry ? [{ label: 'entry', tone: 'good' }] : []}
            >
              <DescriptionList
                items={[
                  { label: 'Activity', value: stage.activity },
                  ...(stage.runnerPool === undefined
                    ? []
                    : [{ label: 'Runner pool', value: stage.runnerPool }]),
                  ...(stage.workspace === undefined
                    ? []
                    : [{ label: 'Workspace', value: stage.workspace }]),
                  {
                    label: 'Routes',
                    value:
                      stage.routes.length === 0 ? (
                        '—'
                      ) : (
                        <>
                          {stage.routes.map((route) => (
                            <div key={route.outcome}>
                              {route.outcome} &rarr; {route.target}
                              {route.concludesWork ? ' (closes work item)' : ''}
                            </div>
                          ))}
                        </>
                      ),
                  },
                ]}
              />
            </ResourceCard>
          ))}
        </CardGrid>
      </TabPanel>
      <TabPanel id="started-by">
        <SectionHeader title="Started by" description="What causes this workflow to start." />
        {startedBy.flags.length > 0 && (
          <Section title="Flags">
            <ItemList label="Flags">
              {startedBy.flags.map((flag) => (
                <ItemRow key={flag} title={flag} />
              ))}
            </ItemList>
          </Section>
        )}
        <Section title="Selectors" description="Work item rules that choose this workflow.">
          {startedBy.selectors.length === 0 ? (
            <EmptyState>No selector starts this workflow</EmptyState>
          ) : (
            <ItemList label="Selectors">
              {startedBy.selectors.map((selector) => (
                <ItemRow
                  key={selector.position}
                  title={`#${selector.position}: ${Object.entries(selector.match)
                    .map(([facet, values]) => `${facet}: ${values.join(', ')}`)
                    .join('; ')} (match ${selector.matchMode})`}
                  meta={
                    selector.shadowedBy.length > 0 ? (
                      <span>shadowed by selector {selector.shadowedBy.join(', ')}</span>
                    ) : undefined
                  }
                />
              ))}
            </ItemList>
          )}
          {startedBy.isDefault && <Hint>Default workflow when no selector matches.</Hint>}
        </Section>
        <Section title="Triggers" description="Schedules and event rules that start it.">
          {startedBy.triggers.length === 0 ? (
            <EmptyState>No trigger starts this workflow</EmptyState>
          ) : (
            <ItemList label="Triggers">
              {startedBy.triggers.map((trigger) => (
                <ItemRow
                  key={trigger.id}
                  title={
                    <Link to={`/triggers/${encodeURIComponent(trigger.id)}`}>{trigger.id}</Link>
                  }
                  meta={
                    <>
                      {trigger.cron !== undefined && <span>cron {trigger.cron}</span>}
                      {trigger.events !== undefined && (
                        <span>events {trigger.events.join(', ')}</span>
                      )}
                      {trigger.capacityAvailable === true && (
                        <span>when capacity is available</span>
                      )}
                      {trigger.contextScope !== undefined && (
                        <span>context scope {trigger.contextScope}</span>
                      )}
                    </>
                  }
                />
              ))}
            </ItemList>
          )}
        </Section>
        <Section title="Parents" description="Workflows that launch this one as a child.">
          {startedBy.parents.length === 0 ? (
            <EmptyState>No workflow launches this one as a child</EmptyState>
          ) : (
            <ItemList label="Parents">
              {startedBy.parents.map((parent) => (
                <ItemRow key={parent} title={<Link to={workflowPath(parent)}>{parent}</Link>} />
              ))}
            </ItemList>
          )}
        </Section>
      </TabPanel>
      <TabPanel id="instances">
        <SectionHeader title="Recent instances" description="Work items that ran this workflow." />
        {definition.recentInstances.length === 0 ? (
          <EmptyState>No instances yet</EmptyState>
        ) : (
          <ItemList label="Recent instances">
            {definition.recentInstances.map((instance) => (
              <ItemRow
                key={instance.workflowInstanceId}
                title={
                  <Link to={`/work/${encodeURIComponent(instance.workItemKey)}`}>
                    {instance.workItemKey}
                  </Link>
                }
                actions={<StatusBadge>{instance.status}</StatusBadge>}
              />
            ))}
          </ItemList>
        )}
      </TabPanel>
    </Tabs>
  );
}
