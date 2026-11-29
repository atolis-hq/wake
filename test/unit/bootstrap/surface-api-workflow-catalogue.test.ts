import { InMemoryEventJournal } from '@atolis-hq/eventing/memory';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { activityName, ActivityRegistry } from '../../../src/activities/index.js';
import type { CompositionRoot } from '../../../src/bootstrap/composition-root.js';
import { createWorkflowCatalogueApplications } from '../../../src/bootstrap/surface-api-workflow-catalogue.js';
import {
  compileWorkflow,
  workflowDefinitionConfigSchema,
  type WorkflowCompileDiagnostic,
} from '../../../src/orchestration/index.js';
import { FakeClock } from '../../e2e/support/world.js';

const registry = () => {
  const result = new ActivityRegistry();
  result.register({
    name: activityName('step'),
    inputSchema: z.object({}),
    outcomeSchema: z.object({ kind: z.literal('done') }),
    outcomeKinds: ['done'],
    resources: [],
    executionKind: 'deterministic',
    handler: {
      async execute() {
        return { kind: 'done' as const };
      },
    },
  });
  return result;
};

const stages = (concludesWork: boolean | undefined) => ({
  only: {
    activity: 'step',
    with: {},
    requiresApproval: false,
    execution: { workspace: 'none', runnerPool: 'light' },
    on: { done: { then: 'done', ...(concludesWork === undefined ? {} : { concludesWork }) } },
  },
});

const raw = {
  main: {
    watches: [
      {
        id: 'review',
        while: { stages: ['only'], statuses: ['waiting'] },
        schedule: { cron: '0 * * * *' },
        workflow: 'pr-review',
        maxPerGroup: 1,
      },
    ],
    stages: stages(true),
  },
  'pr-review': { role: 'child', stages: stages(undefined) },
  lonely: { stages: stages(false) },
};

function composedRoot(position: Record<string, number>): CompositionRoot {
  const names = Object.keys(raw);
  const workflows = Object.fromEntries(
    Object.entries(raw).map(([name, value]) => [name, workflowDefinitionConfigSchema.parse(value)]),
  );
  const diagnostics: WorkflowCompileDiagnostic[] = [];
  const definitions = names.map((name) =>
    compileWorkflow(name, raw[name as keyof typeof raw], registry(), names, (d) =>
      diagnostics.push(d),
    ),
  );
  const instance = (id: string, workflowName: string) => ({
    workflowInstanceId: id,
    workItemId: `work-${id}`,
    workflowName,
    status: 'completed',
  });
  return {
    journal: new InMemoryEventJournal(new FakeClock()),
    config: {
      orchestration: {
        workflows,
        default: 'main',
        workflowSelectors: [
          { match: { tags: ['a'] }, matchMode: 'any', workflow: 'main' },
          { match: { tags: ['a'] }, matchMode: 'any', workflow: 'main' },
        ],
      },
      controlPlane: {
        triggers: [
          {
            id: 't1',
            workflow: 'main',
            on: { cron: '0 * * * *' },
            when: { capacityAvailable: true },
          },
        ],
      },
    },
    workflowDiagnostics: [
      ...diagnostics,
      {
        workflow: 'main',
        stage: 'only',
        outcome: 'blocked',
        role: 'root',
        message: 'Workflow "main" stage "only": declared outcome "blocked" has no route.',
      },
    ],
    orchestration: {
      listCurrentDefinitions: () => definitions.map((definition) => ({ definition })),
    },
    projections: {
      list: async () => [
        { key: 'a', lastGlobalPosition: position.a, value: instance('a', 'main') },
        { key: 'b', lastGlobalPosition: position.b, value: instance('b', 'main') },
        { key: 'c', lastGlobalPosition: 9, value: instance('c', 'pr-review') },
        { key: 'd', lastGlobalPosition: 9, value: null },
      ],
    },
  } as unknown as CompositionRoot;
}

describe('workflow catalogue API', () => {
  const applications = createWorkflowCatalogueApplications(
    composedRoot({ a: 5, b: 7 }),
    () => '2026-11-29T00:00:00.000Z',
  );

  it('lists name and role only', async () => {
    const { data } = await applications.list();
    expect(data).toEqual({
      workflows: [
        { name: 'main', role: 'root' },
        { name: 'pr-review', role: 'child' },
        { name: 'lonely', role: 'root' },
      ],
    });
  });

  it('presents definition and started-by for a root with selectors, trigger and a child', async () => {
    const detail = (await applications.get('main'))!.data;
    expect(detail.role).toBe('root');
    expect(detail.definition.children).toEqual(['pr-review']);
    expect(detail.definition.stages).toEqual([
      {
        id: 'only',
        activity: 'step',
        workspace: 'none',
        runnerPool: 'light',
        routes: [{ outcome: 'done', target: 'done', concludesWork: true }],
      },
    ]);
    expect(detail.definition.diagram.stages[0]).toMatchObject({ closesWorkItem: true });
    expect(detail.definition.warnings).toEqual([
      'Workflow "main" stage "only": declared outcome "blocked" has no route.',
    ]);
    // Most recently touched instance first, ignoring other workflows and null entries.
    expect(detail.definition.recentInstances.map((i) => i.workflowInstanceId)).toEqual(['b', 'a']);
    expect(detail.startedBy).toMatchObject({
      isDefault: true,
      parents: [],
      flags: [],
      selectors: [
        { position: 1, matchMode: 'any', match: { tags: ['a'] }, shadowedBy: [] },
        { position: 2, shadowedBy: [1] },
      ],
      triggers: [{ id: 't1', cron: '0 * * * *', capacityAvailable: true }],
    });
  });

  it('presents a child with its parent and no direct starts, without a concluding route', async () => {
    const detail = (await applications.get('pr-review'))!.data;
    expect(detail.role).toBe('child');
    expect(detail.definition.stages[0]?.routes[0]?.concludesWork).toBe(false);
    expect(detail.definition.diagram.stages[0]?.closesWorkItem).toBeUndefined();
    expect(detail.definition.children).toEqual([]);
    expect(detail.startedBy).toMatchObject({
      selectors: [],
      triggers: [],
      isDefault: false,
      parents: ['main'],
      flags: [],
    });
  });

  it('flags an orphan root with empty started-by sections', async () => {
    const detail = (await applications.get('lonely'))!.data;
    expect(detail.startedBy.selectors).toEqual([]);
    expect(detail.startedBy.triggers).toEqual([]);
    expect(detail.startedBy.parents).toEqual([]);
    expect(detail.startedBy.flags).toEqual([expect.stringContaining('orphan')]);
    expect(detail.definition.recentInstances).toEqual([]);
  });

  it('returns nothing for an unknown workflow', async () => {
    await expect(applications.get('missing')).resolves.toBeUndefined();
  });
});
