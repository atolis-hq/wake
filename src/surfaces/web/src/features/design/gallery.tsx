import { useState } from 'react';
import { Chip } from '../../components/chip.js';
import {
  Button,
  EmptyState,
  ErrorState,
  LoadingState,
  StatusBadge,
} from '../../components/primitives.js';
import {
  CardGrid,
  DataList,
  DescriptionList,
  Disclosure,
  JsonView,
  ResourceCard,
  Section,
  StatRow,
  TabPanel,
  Tabs,
  type DataListColumn,
} from '../../components/ui/index.js';

interface SampleRun {
  readonly id: string;
  readonly activity: string;
  readonly workflow: string;
  readonly stage: string;
  readonly runner: string;
  readonly status: 'DONE' | 'FAILED' | 'REJECTED' | 'RUNNING';
  readonly started: string;
  readonly duration: string;
  readonly usage: string;
  readonly cost: string;
}

const runs: readonly SampleRun[] = [
  [
    '01m8jd1h1mpxp8hxxs8kv0y8hy',
    'issue.complete',
    'dark-factory',
    'complete-issue',
    '?',
    'DONE',
    '29 Nov 00:59',
    '1s',
    '0',
    '$0.00',
  ],
  [
    '01m8jcy48kvebay32drby4nban',
    'agent',
    'dark-factory',
    'review',
    'claude-opus',
    'DONE',
    '29 Nov 00:57',
    '40s',
    '313.3k',
    '$0.43',
  ],
  [
    '01m8jbzaswcn5nej4vcva5txt4',
    'agent',
    'dark-factory',
    'implement',
    'claude-sonnet',
    'DONE',
    '29 Nov 00:41',
    '16m',
    '317.8k',
    '$7.60',
  ],
  [
    '01m8jbx5myt8ffrt19x7mm5v49',
    'agent',
    'pr-review',
    'review',
    'claude-opus',
    'REJECTED',
    '29 Nov 00:39',
    '1m',
    '311.4k',
    '$0.65',
  ],
  [
    '01m8ja9yt2cvq62bgccmw5f2pc',
    'agent',
    'plan-review',
    'review',
    'codex-sol',
    'FAILED',
    '29 Nov 00:12',
    '9s',
    '0',
    '$0.00',
  ],
  [
    '01m8ja8421emk9j34frpwtygnp',
    'agent',
    'dark-factory',
    'refine',
    'claude-haiku',
    'RUNNING',
    '29 Nov 00:11',
    '50s',
    '467.8k',
    '$0.02',
  ],
].map(([id, activity, workflow, stage, runner, status, started, duration, usage, cost]) => ({
  id,
  activity,
  workflow,
  stage,
  runner,
  status,
  started,
  duration,
  usage,
  cost,
})) as SampleRun[];

const statusTone = (status: SampleRun['status']) =>
  status === 'DONE'
    ? 'good'
    : status === 'RUNNING'
      ? 'neutral'
      : status === 'FAILED'
        ? 'bad'
        : 'warning';

export const sampleRunColumns: readonly DataListColumn<SampleRun>[] = [
  {
    id: 'run',
    label: 'Run',
    priority: 'primary',
    render: (r) => (
      <a href="#run">
        {r.activity} · {r.stage}
      </a>
    ),
  },
  {
    id: 'status',
    label: 'Status',
    priority: 'primary',
    status: true,
    render: (r) => <StatusBadge tone={statusTone(r.status)}>{r.status}</StatusBadge>,
  },
  { id: 'started', label: 'Started', priority: 'primary', render: (r) => r.started },
  { id: 'cost', label: 'Cost', priority: 'primary', numeric: true, render: (r) => r.cost },
  { id: 'workflow', label: 'Workflow', priority: 'secondary', render: (r) => r.workflow },
  { id: 'runner', label: 'Runner', priority: 'secondary', render: (r) => r.runner },
  {
    id: 'duration',
    label: 'Duration',
    priority: 'secondary',
    numeric: true,
    render: (r) => r.duration,
  },
  { id: 'usage', label: 'Tokens', priority: 'secondary', numeric: true, render: (r) => r.usage },
  { id: 'id', label: 'Run ID', priority: 'detail', render: (r) => <code>{r.id}</code> },
];

const swatches = [
  '--surface',
  '--surface-panel',
  '--surface-card',
  '--surface-inset',
  '--border',
  '--brand',
  '--accent',
  '--good',
  '--warning',
  '--bad',
  '--ink',
  '--ink-muted',
];
const space = ['--space-1', '--space-2', '--space-3', '--space-4', '--space-5', '--space-6'];

function Gallery() {
  const [tab, setTab] = useState('overview');
  return (
    <>
      <Section
        title="Tokens"
        description="Semantic tokens from styles/tokens.css. Components use these names only."
      >
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(8rem, 1fr))',
            gap: 'var(--space-2)',
          }}
        >
          {swatches.map((token) => (
            <div
              key={token}
              style={{
                border: '1px solid var(--border)',
                borderRadius: 'var(--radius-sm)',
                overflow: 'hidden',
                fontSize: 'var(--text-xs)',
              }}
            >
              <div style={{ height: '2rem', background: `var(${token})` }} />
              <div style={{ padding: '0.25rem 0.4rem' }}>{token}</div>
            </div>
          ))}
        </div>
        <div
          style={{ display: 'flex', alignItems: 'end', gap: 'var(--space-3)', flexWrap: 'wrap' }}
        >
          {space.map((token) => (
            <div key={token} style={{ fontSize: 'var(--text-xs)', color: 'var(--ink-muted)' }}>
              <div
                style={{
                  width: `var(${token})`,
                  height: `var(${token})`,
                  background: 'var(--brand)',
                  marginBottom: 4,
                }}
              />
              {token.replace('--space-', '')}
            </div>
          ))}
        </div>
      </Section>

      <Section title="Status and actions">
        <div
          style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', alignItems: 'center' }}
        >
          <StatusBadge tone="good">Active</StatusBadge>
          <StatusBadge tone="warning">Paused</StatusBadge>
          <StatusBadge tone="bad">Failed</StatusBadge>
          <StatusBadge>Idle</StatusBadge>
          <Chip variant="outline">dark-factory</Chip>
          <Button type="button">Primary</Button>
          <Button type="button" variant="secondary">
            Secondary
          </Button>
        </div>
      </Section>

      <Section
        title="ResourceCard"
        description="Short, config-driven lists: Workflows, Triggers, Connections, Webhooks. Whole card links to its detail page; ⋯ holds quick actions."
      >
        <CardGrid label="Sample triggers">
          <ResourceCard
            to="#t1"
            title="delivery-oversight"
            status={{ label: 'Paused', tone: 'warning' }}
            meta={[
              { label: 'Next run', value: '29 Nov 09:00 UTC' },
              { label: 'Workflow', value: 'delivery-oversight' },
              { label: 'Last', value: 'completed' },
            ]}
            actions={[
              { label: 'Resume', onSelect: () => undefined },
              { label: 'Run now', onSelect: () => undefined },
            ]}
          />
          <ResourceCard
            to="#t2"
            title="corum-delivery-oversight"
            status={{ label: 'Active', tone: 'good' }}
            meta={[
              { label: 'Next run', value: '29 Nov 09:00 UTC' },
              { label: 'Workflow', value: 'corum-delivery-oversight' },
              { label: 'Last', value: 'completed' },
            ]}
            actions={[
              { label: 'Pause', onSelect: () => undefined },
              { label: 'Run now', onSelect: () => undefined },
            ]}
          />
          <ResourceCard to="#w1" title="dark-factory" badges={[{ label: 'root' }]} />
          <ResourceCard
            to="#w2"
            title="a-trigger-with-a-very-long-name-that-has-to-wrap-onto-more-than-one-line-somewhere"
            status={{ label: 'Failing', tone: 'bad' }}
            description="Long names wrap; description is optional and one or two lines."
            meta={[{ label: 'Next run', value: '—' }]}
            actions={[{ label: 'Run now', onSelect: () => undefined }]}
          />
        </CardGrid>
      </Section>

      <Section
        title="Tabs, disclosures and JSON"
        description="Secondary content has its own tab. JSON keeps long lines and full height."
      >
        <div style={{ padding: 'var(--space-5)', minWidth: 0 }}>
          <Tabs
            label="Example detail"
            value={tab}
            onValueChange={setTab}
            tabs={[
              { id: 'overview', label: 'Overview' },
              { id: 'definition', label: 'Definition' },
            ]}
          >
            <TabPanel id="overview">
              <p>Static overview description. Select Definition to inspect the payload.</p>
            </TabPanel>
            <TabPanel id="definition">
              <Disclosure title="Definition" defaultOpen>
                <JsonView
                  value={{
                    workflow: 'delivery-oversight',
                    enabled: true,
                    attempts: 3,
                    description:
                      'A deliberately long line to check horizontal scrolling on a narrow phone without wrapping the JSON or clipping its height.',
                  }}
                />
              </Disclosure>
            </TabPanel>
          </Tabs>
        </div>
      </Section>

      <Section
        title="DataList"
        description="Long, data-driven lists. Table when wide; compact rows when narrow (title, status, a few facts), everything else under Details. Columns are tagged primary / secondary / detail once."
      >
        <DataList
          caption="Execution runs"
          rows={runs}
          rowKey={(r) => r.id}
          columns={sampleRunColumns}
        />
      </Section>

      <Section
        title="Detail page"
        description="Section + DescriptionList replace stacked label/value paragraphs and raw JSON."
      >
        <DescriptionList
          status={<StatusBadge tone="warning">Paused</StatusBadge>}
          items={[
            { label: 'Slot holder', value: 'No active invocation' },
            { label: 'Workflow', value: 'delivery-oversight' },
            { label: 'Next run (UTC)', value: '29 Nov 09:00' },
            { label: 'Pause reason', value: 'Operator pause' },
            { label: 'Latest invocation', value: <a href="#w">work-01m5dnd6kyj8eb15pz78f8mgas</a> },
          ]}
        />
      </Section>

      <Section title="Stat tiles">
        <StatRow
          stats={[
            { label: 'Runs', value: '91' },
            { label: 'Completed', value: '177' },
            { label: 'Failed', value: '47' },
            { label: 'Median duration', value: '40 s' },
            { label: 'Total cost', value: '$74.20' },
          ]}
        />
      </Section>

      <Section title="States">
        <LoadingState label="Loading runs" />
        <EmptyState>No runs in this window</EmptyState>
        <ErrorState error={new Error('The API did not respond')} retry={() => undefined} />
      </Section>
    </>
  );
}

/** Dev-only component gallery. The phone frame resizes the container, which the components query. */
export function DesignGallery() {
  const [phone, setPhone] = useState(false);
  return (
    <main style={{ padding: 'var(--space-5)', maxWidth: 'var(--content-width)', margin: '0 auto' }}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: 'var(--space-5)',
        }}
      >
        <h1 style={{ margin: 0 }}>Wake design system</h1>
        <Button type="button" variant="secondary" onClick={() => setPhone(!phone)}>
          {phone ? 'Desktop width' : 'Phone width (390px)'}
        </Button>
      </div>
      <div
        style={
          phone
            ? {
                width: 390,
                margin: '0 auto',
                padding: 'var(--space-3)',
                border: '1px dashed var(--border-strong)',
                borderRadius: 'var(--radius)',
              }
            : undefined
        }
      >
        <Gallery />
      </div>
    </main>
  );
}
