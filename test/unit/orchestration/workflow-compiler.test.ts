import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  ActivityRegistry,
  activityName,
  agentActivityDefinition,
} from '../../../src/activities/index.js';
import {
  compileWorkflow,
  stageName,
  type WorkflowCompileDiagnostic,
} from '../../../src/orchestration/index.js';

function registry(): ActivityRegistry {
  const result = new ActivityRegistry();
  for (const name of ['implement', 'review']) {
    result.register({
      name: activityName(name),
      inputSchema: z.object({ prompt: z.string() }).strict(),
      outcomeSchema: z.object({ kind: z.string() }).strict(),
      outcomeKinds: ['done'],
      resources: [],
      executionKind: 'deterministic',
      handler: {
        async execute() {
          return { kind: 'done' };
        },
      },
    });
  }
  return result;
}

describe('compileWorkflow', () => {
  it('reports every unrouted declared outcome and accepts explicit handling', () => {
    const activities = registry();
    activities.register({
      inputSchema: z.object({ prompt: z.string() }).strict(),
      outcomeSchema: z.object({ kind: z.string() }).strict(),
      resources: [],
      executionKind: 'deterministic',
      handler: {
        async execute() {
          return { kind: 'done' };
        },
      },
      name: activityName('waiting-task'),
      outcomeKinds: ['done', 'waiting', 'blocked', 'failed'],
    });
    const diagnostics: WorkflowCompileDiagnostic[] = [];
    const stage = {
      activity: 'waiting-task',
      with: { prompt: 'go' },
      on: { done: { then: 'done', concludesWork: false } },
    };
    compileWorkflow(
      'delivery',
      { stages: { implement: stage } },
      activities,
      ['delivery'],
      (diagnostic) => diagnostics.push(diagnostic),
    );
    expect(diagnostics).toEqual(
      ['waiting', 'blocked', 'failed'].map((outcome) => ({
        workflow: 'delivery',
        stage: 'implement',
        outcome,
        role: 'root',
        message: `Workflow "delivery" stage "implement": declared outcome "${outcome}" has no route.`,
      })),
    );
    diagnostics.length = 0;
    const optedOut = compileWorkflow(
      'delivery',
      {
        stages: {
          implement: { ...stage, intentionallyUnroutedOutcomes: ['waiting', 'blocked', 'failed'] },
        },
      },
      activities,
      ['delivery'],
      (diagnostic) => diagnostics.push(diagnostic),
    );
    expect(diagnostics).toEqual([]);
    expect(optedOut.stages[stageName('implement')]?.on.waiting).toBeUndefined();

    compileWorkflow(
      'delivery',
      {
        stages: {
          implement: {
            ...stage,
            on: {
              ...stage.on,
              waiting: { then: 'await-human' },
              blocked: { then: 'await-human', await: { signal: 'approved', from: ['human'] } },
              failed: { then: 'done', concludesWork: false, retry: { max: 1 } },
            },
          },
        },
      },
      activities,
      ['delivery'],
      (diagnostic) => diagnostics.push(diagnostic),
    );
    expect(diagnostics).toEqual([]);
  });

  it('compiles owned shapes and defaults entry to the first stage', () => {
    const compiled = compileWorkflow(
      'default',
      {
        stages: {
          implement: {
            activity: 'implement',
            with: { prompt: 'go' },
            execution: { workspace: 'branch', runnerPool: 'standard' },
            on: {
              done: {
                activities: [{ use: 'review', with: { prompt: 'check' } }],
                then: 'done',
                concludesWork: false,
              },
            },
          },
        },
      },
      registry(),
    );
    expect(compiled.entry).toBe('implement');
    expect(compiled.stages[stageName('implement')]?.on.done?.id).toBe('default:implement:done');
    expect(compiled.stages[stageName('implement')]?.with).toEqual({ prompt: 'go' });
  });

  it.each([
    [
      'unknown Activity',
      {
        stages: {
          a: {
            activity: 'missing',
            with: {},
            on: { done: { then: 'done', concludesWork: false } },
          },
        },
      },
    ],
    [
      'invalid Activity input',
      {
        stages: {
          a: {
            activity: 'implement',
            with: {},
            on: { done: { then: 'done', concludesWork: false } },
          },
        },
      },
    ],
    [
      'unknown transition target',
      {
        stages: {
          a: { activity: 'implement', with: { prompt: 'x' }, on: { done: { then: 'missing' } } },
        },
      },
    ],
    [
      'unreachable stage',
      {
        stages: {
          a: {
            activity: 'implement',
            with: { prompt: 'x' },
            on: { done: { then: 'done', concludesWork: false } },
          },
          b: {
            activity: 'review',
            with: { prompt: 'x' },
            on: { done: { then: 'done', concludesWork: false } },
          },
        },
      },
    ],
  ])('rejects an %s', (_label, config) => {
    expect(() => compileWorkflow('default', config, registry())).toThrow();
  });

  it('requires a repeat limit on every cycle-closing route', () => {
    const config = {
      entry: 'a',
      stages: {
        a: { activity: 'implement', with: { prompt: 'x' }, on: { done: { then: 'b' } } },
        b: { activity: 'review', with: { prompt: 'x' }, on: { done: { then: 'a' } } },
      },
    };
    expect(() => compileWorkflow('loop', config, registry())).toThrow(/repeat\.max/);
    const bounded = structuredClone(config);
    bounded.stages.a.on.done = { then: 'b', repeat: { max: 2 } } as never;
    bounded.stages.b.on.done = { then: 'a', repeat: { max: 2 } } as never;
    expect(compileWorkflow('loop', bounded, registry()).entry).toBe('a');
  });

  it('does not require repository, issue, or provider configuration', () => {
    expect(
      compileWorkflow(
        'plain',
        {
          stages: {
            a: {
              activity: 'implement',
              with: { prompt: 'x' },
              on: { done: { then: 'done', concludesWork: false } },
            },
          },
        },
        registry(),
      ),
    ).toBeDefined();
  });

  it('compiles a watch gate with a self-loop rejection target', () => {
    const diagnostics: WorkflowCompileDiagnostic[] = [];
    const compiled = compileWorkflow(
      'parent',
      {
        stages: {
          implement: {
            activity: 'implement',
            with: { prompt: 'x' },
            on: { done: { then: 'done', concludesWork: false, watchGates: ['pr-review'] } },
          },
        },
        watches: [
          {
            id: 'pr-review',
            while: { stages: ['implement'], statuses: ['waiting'] },
            on: { events: ['review.requested'] },
            workflow: 'pr-review',
            maxPerGroup: 1,
          },
        ],
      },
      registry(),
      ['parent', 'pr-review'],
      (diagnostic) => diagnostics.push(diagnostic),
    );
    expect(diagnostics).toEqual([]);
    expect(compiled.stages[stageName('implement')]?.on.done?.watchGates?.[0]).toEqual({
      watch: 'pr-review',
      onRejectTarget: { kind: 'stage', stage: 'implement' },
    });
  });

  it('compiles a failing-checks watch predicate', () => {
    const compiled = compileWorkflow(
      'parent',
      {
        stages: {
          implement: {
            activity: 'implement',
            with: { prompt: 'x' },
            on: { done: { then: 'done', concludesWork: false } },
          },
        },
        watches: [
          {
            id: 'failed-checks',
            while: { stages: ['implement'], statuses: ['active'] },
            on: { events: ['pr.checks-changed'] },
            where: { checks: 'failing' },
            workflow: 'pr-review',
            maxPerGroup: 1,
          },
        ],
      },
      registry(),
      ['parent', 'pr-review'],
    );

    expect(compiled.watches[0]?.where).toEqual({ checks: 'failing' });
  });

  it('rejects a failing-checks watch predicate on a different event', () => {
    expect(() =>
      compileWorkflow(
        'parent',
        {
          stages: {
            implement: {
              activity: 'implement',
              with: { prompt: 'x' },
              on: { done: { then: 'done', concludesWork: false } },
            },
          },
          watches: [
            {
              id: 'failed-checks',
              while: { stages: ['implement'], statuses: ['active'] },
              on: { events: ['review.requested'] },
              where: { checks: 'failing' },
              workflow: 'pr-review',
              maxPerGroup: 1,
            },
          ],
        },
        registry(),
        ['parent', 'pr-review'],
      ),
    ).toThrow(/where\.checks.*pr\.checks-changed/i);
  });

  it('validates watchGate references and multiplicity', () => {
    const base = {
      stages: {
        implement: {
          activity: 'implement',
          with: { prompt: 'x' },
          on: { done: { then: 'done', concludesWork: false, watchGates: ['ghost'] } },
        },
      },
    };
    expect(() => compileWorkflow('parent', base, registry())).toThrow(/Unknown watch reference/);
    expect(() =>
      compileWorkflow(
        'parent',
        {
          ...base,
          stages: {
            implement: {
              ...base.stages.implement,
              on: { done: { then: 'done', concludesWork: false, watchGates: ['a', 'b'] } },
            },
          },
          watches: [
            {
              id: 'a',
              while: { stages: ['implement'], statuses: ['waiting'] },
              on: { events: ['a.event'] },
              workflow: 'a',
              maxPerGroup: 1,
            },
            {
              id: 'b',
              while: { stages: ['implement'], statuses: ['waiting'] },
              on: { events: ['b.event'] },
              workflow: 'b',
              maxPerGroup: 1,
            },
          ],
        },
        registry(),
        ['parent', 'a', 'b'],
      ),
    ).toThrow(/exactly 1 is supported/);
  });

  it('requires approval on a done route by default when nothing else gates it', () => {
    const compiled = compileWorkflow(
      'default',
      {
        stages: {
          implement: {
            activity: 'implement',
            with: { prompt: 'x' },
            on: { done: { then: 'done', concludesWork: false } },
          },
        },
      },
      registry(),
    );
    expect(compiled.stages[stageName('implement')]?.on.done?.await).toEqual({
      signal: 'approved',
      from: [{ kind: 'human' }],
      resume: { kind: 'complete' },
    });
  });

  it('skips the default approval when the stage opts out with requiresApproval: false', () => {
    const compiled = compileWorkflow(
      'default',
      {
        stages: {
          implement: {
            activity: 'implement',
            with: { prompt: 'x' },
            on: { done: { then: 'done', concludesWork: false } },
            requiresApproval: false,
          },
        },
      },
      registry(),
    );
    expect(compiled.stages[stageName('implement')]?.on.done?.await).toBeUndefined();
  });

  it('carries an explicit await deadline into the compiled route', () => {
    const compiled = compileWorkflow(
      'default',
      {
        stages: {
          implement: {
            activity: 'implement',
            with: { prompt: 'x' },
            on: {
              done: {
                then: 'done',
                concludesWork: false,
                await: { signal: 'approved', from: ['human'], timeoutMs: 60_000 },
              },
            },
          },
        },
      },
      registry(),
    );
    expect(compiled.stages[stageName('implement')]?.on.done?.await?.timeoutMs).toBe(60_000);
  });

  it('never layers the default approval on top of an explicit watchGate', () => {
    for (const requiresApproval of [undefined, true, false] as const) {
      const compiled = compileWorkflow(
        'parent',
        {
          stages: {
            implement: {
              activity: 'implement',
              with: { prompt: 'x' },
              on: { done: { then: 'done', concludesWork: false, watchGates: ['pr-review'] } },
              ...(requiresApproval === undefined ? {} : { requiresApproval }),
            },
          },
          watches: [
            {
              id: 'pr-review',
              while: { stages: ['implement'], statuses: ['waiting'] },
              on: { events: ['review.requested'] },
              workflow: 'pr-review',
              maxPerGroup: 1,
            },
          ],
        },
        registry(),
        ['parent', 'pr-review'],
      );
      const route = compiled.stages[stageName('implement')]?.on.done;
      expect(route?.await).toBeUndefined();
      expect(route?.watchGates).toHaveLength(1);
    }
  });
});

it('validates agent vars during workflow compilation', () => {
  const activities = new ActivityRegistry();
  activities.register(agentActivityDefinition);
  const workflow = (vars: unknown) => ({
    stages: {
      assess: {
        activity: 'agent',
        with: { template: 'triage-assign', vars },
        on: { done: { then: 'done', concludesWork: false } },
      },
    },
  });
  expect(() => compileWorkflow('test', workflow({ focus: 'text' }), activities)).not.toThrow();
  expect(() => compileWorkflow('test', workflow({ focus: 42 }), activities)).toThrow();
  expect(() => compileWorkflow('test', workflow({ 'bad.key': 'text' }), activities)).toThrow();
});

it('compiles and freezes remaining costs from registry execution kinds', () => {
  const activities = registry();
  activities.register(agentActivityDefinition);
  const compiled = compileWorkflow(
    'costs',
    {
      stages: {
        first: {
          activity: 'agent',
          with: { template: 'triage-assign' },
          requiresApproval: false,
          on: { done: { then: 'gate' } },
        },
        gate: {
          activity: 'review',
          with: { prompt: 'check' },
          requiresApproval: false,
          on: { done: { then: 'last' } },
        },
        last: {
          activity: 'agent',
          with: { template: 'triage-assign' },
          requiresApproval: false,
          on: { done: { then: 'done', concludesWork: false } },
        },
      },
    },
    activities,
  );
  expect(compiled.remainingAgentSteps).toEqual({ first: 2, gate: 1, last: 1 });
  expect(Object.isFrozen(compiled.remainingAgentSteps)).toBe(true);
});
