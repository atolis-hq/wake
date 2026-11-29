import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { activityName, ActivityRegistry } from '../../../src/activities/index.js';
import {
  analyseWorkflowReferences,
  compileWorkflow,
  stageName,
  workflowDefinitionConfigSchema,
  WorkflowReferenceSeverity,
  WorkflowRole,
  type WorkflowDefinitionConfig,
} from '../../../src/orchestration/index.js';

function registry() {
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
}

const stage = (on: Record<string, unknown>) => ({
  activity: 'step',
  with: {},
  requiresApproval: false,
  on,
});

const workflow = (role: string | undefined, route: Record<string, unknown>) => ({
  ...(role === undefined ? {} : { role }),
  stages: { only: stage({ done: route }) },
});

describe('workflow role schema', () => {
  it('accepts root and child and rejects anything else', () => {
    for (const role of ['root', 'child'])
      expect(
        workflowDefinitionConfigSchema.safeParse(
          workflow(role, { then: 'done', concludesWork: false }),
        ).success,
      ).toBe(true);
    expect(
      workflowDefinitionConfigSchema.safeParse(
        workflow('entry', { then: 'done', concludesWork: false }),
      ).success,
    ).toBe(false);
  });

  it('compiles an absent role as root', () => {
    const compiled = compileWorkflow(
      'w',
      workflow(undefined, { then: 'done', concludesWork: false }),
      registry(),
    );
    expect(compiled.role).toBe(WorkflowRole.Root);
  });
});

describe('concludesWork by role', () => {
  it('still requires an explicit decision on a root workflow', () => {
    for (const role of [undefined, 'root'])
      expect(() => compileWorkflow('w', workflow(role, { then: 'done' }), registry())).toThrow(
        /requires explicit concludesWork/,
      );
  });

  it('defaults a child done route to not concluding', () => {
    const compiled = compileWorkflow('w', workflow('child', { then: 'done' }), registry());
    expect(compiled.role).toBe(WorkflowRole.Child);
    expect(compiled.stages[stageName('only')]?.on.done?.target).toEqual({ kind: 'complete' });
  });

  it('defaults child watch rejection and resource transition decisions', () => {
    const compiled = compileWorkflow(
      'w',
      {
        role: 'child',
        watches: [
          {
            id: 'review',
            while: { stages: ['only'], statuses: ['waiting'] },
            schedule: { cron: '0 * * * *' },
            workflow: 'w',
            maxPerGroup: 1,
          },
        ],
        stages: {
          only: stage({
            done: {
              then: 'wait',
              watchGates: undefined,
              resourceTransitions: [
                { events: ['pr.state-changed'], where: { state: 'merged' }, then: 'done' },
              ],
            },
          }),
        },
      },
      registry(),
    );
    expect(compiled.stages[stageName('only')]?.on.done?.resourceTransitions?.[0]?.target).toEqual({
      kind: 'complete',
    });
  });

  it('rejects an explicit concludesWork: true on a child', () => {
    const result = workflowDefinitionConfigSchema.safeParse(
      workflow('child', { then: 'done', concludesWork: true }),
    );
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error?.issues)).toMatch(/must not declare concludesWork: true/);
  });

  it('accepts an explicit concludesWork: false on a child', () => {
    expect(
      workflowDefinitionConfigSchema.safeParse(
        workflow('child', { then: 'done', concludesWork: false }),
      ).success,
    ).toBe(true);
  });
});

describe('workflow reference analysis', () => {
  const def = (
    role: 'root' | 'child' | undefined,
    extra: Partial<WorkflowDefinitionConfig> = {},
  ): WorkflowDefinitionConfig =>
    ({
      ...(role === undefined ? {} : { role }),
      stages: {},
      ...extra,
    }) as WorkflowDefinitionConfig;
  const watch = (workflow: string) =>
    ({
      id: 'w',
      while: { stages: ['s'], statuses: ['waiting'] },
      schedule: { cron: '* * * * *' },
      workflow,
      maxPerGroup: 1,
    }) as never;
  const selector = (workflow: string) =>
    ({ match: { tags: ['x'] }, matchMode: 'any', workflow }) as never;

  const analyse = (
    workflows: Record<string, WorkflowDefinitionConfig>,
    over: { selectors?: never[]; triggers?: { id: string; workflow: string }[] } = {},
  ) =>
    analyseWorkflowReferences({
      workflows,
      selectors: over.selectors ?? [],
      triggers: over.triggers ?? [],
      defaultWorkflow: 'main',
    });

  it('reports a selector or trigger that starts a child as an error', () => {
    const result = analyse(
      { main: def('root', { watches: [watch('kid')] }), kid: def('child') },
      { selectors: [selector('kid')], triggers: [{ id: 't1', workflow: 'kid' }] },
    );
    const errors = result.diagnostics.filter((d) => d.severity === WorkflowReferenceSeverity.Error);
    expect(errors.map((d) => d.message)).toEqual([
      expect.stringContaining('workflowSelectors[0]'),
      expect.stringContaining('trigger "t1"'),
    ]);
  });

  it('reports a child named as the default workflow as an error', () => {
    const result = analyseWorkflowReferences({
      workflows: { main: def('root'), kid: def('child') },
      selectors: [],
      triggers: [],
      defaultWorkflow: 'kid',
    });
    expect(
      result.diagnostics.filter((d) => d.severity === WorkflowReferenceSeverity.Error),
    ).toEqual([
      expect.objectContaining({
        workflow: 'kid',
        message: expect.stringContaining('orchestration.default names child workflow "kid"'),
      }),
    ]);
  });

  it('warns when a launched workflow is not marked child', () => {
    const result = analyse({
      main: def('root', { watches: [watch('kid')] }),
      kid: def(undefined),
    });
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        severity: WorkflowReferenceSeverity.Warning,
        workflow: 'kid',
        message: expect.stringContaining('not marked role: child'),
      }),
    ]);
  });

  it('warns about orphan root and orphan child workflows, but not the default', () => {
    const result = analyse({
      main: def('root'),
      lonely: def('root'),
      stray: def('child'),
    });
    expect(result.diagnostics.map((d) => [d.workflow, d.severity])).toEqual([
      ['lonely', WorkflowReferenceSeverity.Warning],
      ['stray', WorkflowReferenceSeverity.Warning],
    ]);
  });

  it('records starts, parents and identical-match shadowing', () => {
    const result = analyse(
      { main: def('root'), kid: def('child', {}), other: def('root') },
      { selectors: [selector('main'), selector('other')] },
    );
    expect(result.startedBy.other?.selectors[0]).toMatchObject({ index: 1, shadowedBy: [0] });
    expect(result.startedBy.main?.isDefault).toBe(true);
  });
});
