import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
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
  Panel,
} from '../../components/primitives.js';
import { WorkflowDiagramView } from '../workflow-diagram/workflow-diagram.js';

const workflowPath = (name: string) => `/workflows/${encodeURIComponent(name)}`;

const ROLE_GROUPS = [
  { role: 'root', title: 'Root workflows' },
  { role: 'child', title: 'Child workflows' },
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
      {ROLE_GROUPS.map(({ role, title }) => {
        const members = summaries.workflows.filter((workflow) => workflow.role === role);
        return (
          <section key={role} aria-labelledby={`workflows-${role}`}>
            <h2 id={`workflows-${role}`}>{title}</h2>
            {members.length === 0 ? (
              <EmptyState>No {role} workflows</EmptyState>
            ) : (
              <ul>
                {members.map((workflow) => (
                  <li key={workflow.name}>
                    <Link to={workflowPath(workflow.name)}>{workflow.name}</Link>{' '}
                    <small>({workflow.role})</small>
                  </li>
                ))}
              </ul>
            )}
          </section>
        );
      })}
    </>
  );
}

export function WorkflowsPage() {
  return (
    <>
      <PageHeader title="Workflows" />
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

export function WorkflowDetailView({ workflow }: { readonly workflow: WorkflowDetailResponse }) {
  const { definition, startedBy } = workflow;
  return (
    <>
      <PageHeader title={`${workflow.name} (${workflow.role})`} />
      <p>
        <Link to="/workflows">All workflows</Link>
      </p>
      <section aria-labelledby="workflow-definition">
        <h2 id="workflow-definition">Definition</h2>
        <Panel>
          <p>
            Entry stage: <code>{definition.entry}</code>
          </p>
          <WorkflowDiagramView diagram={definition.diagram} />
          <p>
            Stages marked &ldquo;closes work item&rdquo; contain a route with{' '}
            <code>concludesWork: true</code>.
          </p>
        </Panel>
        <Panel>
          <h3>Stages</h3>
          <ul>
            {definition.stages.map((stage) => (
              <li key={stage.id}>
                <strong>{stage.id}</strong> ({stage.activity}
                {stage.runnerPool === undefined ? '' : `, runner pool ${stage.runnerPool}`}
                {stage.workspace === undefined ? '' : `, workspace ${stage.workspace}`})
                <ul>
                  {stage.routes.map((route) => (
                    <li key={route.outcome}>
                      {route.outcome} &rarr; {route.target}
                      {route.concludesWork ? ' (closes work item)' : ''}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </Panel>
        <Panel>
          <h3>Child workflows</h3>
          {definition.children.length === 0 ? (
            <EmptyState>This workflow launches no child workflows</EmptyState>
          ) : (
            <ul>
              {definition.children.map((child) => (
                <li key={child}>
                  <Link to={workflowPath(child)}>{child}</Link>
                </li>
              ))}
            </ul>
          )}
        </Panel>
        <Panel>
          <h3>Configuration warnings</h3>
          {definition.warnings.length === 0 ? (
            <EmptyState>No warnings</EmptyState>
          ) : (
            <ul>
              {definition.warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          )}
        </Panel>
        <Panel>
          <h3>Recent instances</h3>
          {definition.recentInstances.length === 0 ? (
            <EmptyState>No instances yet</EmptyState>
          ) : (
            <ul>
              {definition.recentInstances.map((instance) => (
                <li key={instance.workflowInstanceId}>
                  <Link to={`/work/${encodeURIComponent(instance.workItemKey)}`}>
                    {instance.workItemKey}
                  </Link>{' '}
                  ({instance.status})
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </section>
      <section aria-labelledby="workflow-started-by">
        <h2 id="workflow-started-by">Started by</h2>
        {startedBy.flags.length > 0 && (
          <Panel>
            <h3>Flags</h3>
            <ul>
              {startedBy.flags.map((flag) => (
                <li key={flag}>{flag}</li>
              ))}
            </ul>
          </Panel>
        )}
        <Panel>
          <h3>Selectors</h3>
          {startedBy.selectors.length === 0 ? (
            <EmptyState>No selector starts this workflow</EmptyState>
          ) : (
            <ul>
              {startedBy.selectors.map((selector) => (
                <li key={selector.position}>
                  #{selector.position}:{' '}
                  {Object.entries(selector.match)
                    .map(([facet, values]) => `${facet}: ${values.join(', ')}`)
                    .join('; ')}{' '}
                  (match {selector.matchMode})
                  {selector.shadowedBy.length > 0
                    ? ` - shadowed by selector ${selector.shadowedBy.join(', ')}`
                    : ''}
                </li>
              ))}
            </ul>
          )}
          {startedBy.isDefault && <p>Default workflow when no selector matches.</p>}
        </Panel>
        <Panel>
          <h3>Triggers</h3>
          {startedBy.triggers.length === 0 ? (
            <EmptyState>No trigger starts this workflow</EmptyState>
          ) : (
            <ul>
              {startedBy.triggers.map((trigger) => (
                <li key={trigger.id}>
                  <Link to={`/triggers/${encodeURIComponent(trigger.id)}`}>{trigger.id}</Link>
                  {trigger.cron === undefined ? '' : `, cron ${trigger.cron}`}
                  {trigger.events === undefined ? '' : `, events ${trigger.events.join(', ')}`}
                  {trigger.capacityAvailable === true ? ', when capacity is available' : ''}
                  {trigger.contextScope === undefined
                    ? ''
                    : `, context scope ${trigger.contextScope}`}
                </li>
              ))}
            </ul>
          )}
        </Panel>
        <Panel>
          <h3>Parents</h3>
          {startedBy.parents.length === 0 ? (
            <EmptyState>No workflow launches this one as a child</EmptyState>
          ) : (
            <ul>
              {startedBy.parents.map((parent) => (
                <li key={parent}>
                  <Link to={workflowPath(parent)}>{parent}</Link>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </section>
    </>
  );
}
