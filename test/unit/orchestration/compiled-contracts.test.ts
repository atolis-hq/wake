import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  ActivityExecutionKind,
  ActivityRegistry,
  activityName,
} from '../../../src/activities/index.js';
import {
  ApprovalAuthorityKind,
  TransitionTargetKind,
  commandName,
  compileWorkflow,
  outcomeRouteConfigSchema,
  signalName,
  stageName,
  workflowName,
} from '../../../src/orchestration/index.js';

function registry(): ActivityRegistry {
  const result = new ActivityRegistry();
  result.register({
    name: activityName('implement'),
    inputSchema: z.object({}).strict(),
    outcomeSchema: z.object({ kind: z.enum(['done', 'blocked']) }).strict(),
    outcomeKinds: ['done', 'blocked'],
    resources: [],
    executionKind: ActivityExecutionKind.Deterministic,
    handler: {
      async execute() {
        return { kind: 'done' };
      },
    },
  });
  return result;
}

describe('compiled workflow contracts', () => {
  it('accepts a bare watch id as watchGates shorthand', () => {
    expect(
      outcomeRouteConfigSchema.safeParse({
        then: 'done',
        concludesWork: false,
        watchGates: ['pr-review'],
      }).success,
    ).toBe(true);
  });

  it('accepts a full watchGates entry with onReject', () => {
    expect(
      outcomeRouteConfigSchema.safeParse({
        then: 'done',
        concludesWork: false,
        watchGates: [{ watch: 'pr-review', onReject: { then: 'implement' } }],
      }).success,
    ).toBe(true);
  });

  it('rejects a watchGates entry with unknown fields', () => {
    expect(
      outcomeRouteConfigSchema.safeParse({
        then: 'done',
        concludesWork: false,
        watchGates: [{ watch: 'pr-review', extra: true }],
      }).success,
    ).toBe(false);
  });

  it('accepts only the documented primary-PR event transitions', () => {
    expect(
      outcomeRouteConfigSchema.safeParse({
        then: 'done',
        concludesWork: false,
        resourceTransitions: [
          { events: ['pr.review-accepted'] },
          { events: ['pr.state-changed'], where: { state: 'merged' } },
          { events: ['pr.checks-changed'], where: { checks: 'failing' }, then: 'implement' },
        ],
      }).success,
    ).toBe(true);
    expect(
      outcomeRouteConfigSchema.safeParse({
        then: 'done',
        concludesWork: false,
        resourceTransitions: [{ events: ['pr.state-changed'], where: { state: 'closed' } }],
      }).success,
    ).toBe(false);
  });

  it('rejects a workflow outcome route not declared by its Activity', () => {
    expect(() =>
      compileWorkflow(
        'default',
        {
          stages: {
            implement: {
              activity: 'implement',
              with: {},
              on: { typo: { then: 'done', concludesWork: false } },
            },
          },
        },
        registry(),
      ),
    ).toThrow(/outcome route.*typo.*implement/i);
  });

  it('compiles workflow, stage, Activity, and command names to branded identifiers', () => {
    const compiled = compileWorkflow(
      'default',
      {
        commands: {
          '/retry': {
            activity: 'implement',
            with: {},
            allowedActors: [ApprovalAuthorityKind.Human],
          },
        },
        stages: {
          implement: {
            activity: 'implement',
            with: {},
            on: { done: { then: 'done', concludesWork: false }, blocked: { then: 'await-human' } },
          },
        },
      },
      registry(),
    );

    expect(compiled.name).toBe(workflowName('default'));
    expect(compiled.entry).toBe(stageName('implement'));
    expect(compiled.stages[stageName('implement')]?.activity).toBe(activityName('implement'));
    expect(compiled.commands[commandName('/retry')]?.activity).toBe(activityName('implement'));
  });

  it('compiles terminal words to structural targets rather than stage strings', () => {
    const compiled = compileWorkflow(
      'default',
      {
        stages: {
          implement: {
            activity: 'implement',
            with: {},
            on: { done: { then: 'done', concludesWork: false }, blocked: { then: 'await-human' } },
          },
        },
      },
      registry(),
    );

    const routes = compiled.stages[stageName('implement')]!.on;
    expect(routes.done?.target).toEqual({ kind: TransitionTargetKind.Complete });
    expect(routes.blocked?.target).toEqual({
      kind: TransitionTargetKind.AwaitSignal,
      signal: signalName('blocked'),
    });
    expect(routes.done).not.toHaveProperty('then');
  });

  it('compiles a done route to a durable resource-transition wait', () => {
    const compiled = compileWorkflow(
      'default',
      {
        stages: {
          merge: {
            activity: 'implement',
            with: {},
            on: {
              done: {
                then: 'wait',
                resourceTransitions: [
                  {
                    events: ['pr.state-changed'],
                    where: { state: 'merged' },
                    then: 'complete-issue',
                  },
                ],
              },
              blocked: { then: 'await-human' },
            },
            requiresApproval: false,
          },
          'complete-issue': {
            activity: 'implement',
            with: {},
            on: { done: { then: 'done', concludesWork: false }, blocked: { then: 'await-human' } },
          },
        },
      },
      registry(),
    );

    expect(compiled.stages[stageName('merge')]?.on.done?.target).toEqual({
      kind: TransitionTargetKind.ResourceTransitionWait,
    });
  });

  it.each([
    ['omits resourceTransitions', { then: 'wait' }],
    [
      'omits a resource transition target',
      {
        then: 'wait',
        resourceTransitions: [{ events: ['pr.state-changed'], where: { state: 'merged' } }],
      },
    ],
    [
      'targets wait from a resource transition',
      {
        then: 'wait',
        resourceTransitions: [
          { events: ['pr.state-changed'], where: { state: 'merged' }, then: 'wait' },
        ],
      },
    ],
  ])('rejects a wait route that %s', (_reason, done) => {
    expect(() =>
      compileWorkflow(
        'default',
        {
          stages: {
            merge: {
              activity: 'implement',
              with: {},
              on: { done, blocked: { then: 'await-human' } },
              requiresApproval: false,
            },
          },
        },
        registry(),
      ),
    ).toThrow(/wait.*resourceTransitions|resourceTransitions.*wait/i);
  });
});

describe('compiled workflow signal contracts', () => {
  it('rejects an await-human route whose outcome kind is not a SignalName', () => {
    const activities = registry();
    activities.register({
      name: activityName('request-input'),
      inputSchema: z.object({}).strict(),
      outcomeSchema: z.object({ kind: z.literal('needs_input') }).strict(),
      outcomeKinds: ['needs_input'],
      resources: [],
      executionKind: ActivityExecutionKind.Deterministic,
      handler: {
        async execute() {
          return { kind: 'needs_input' };
        },
      },
    });

    expect(() =>
      compileWorkflow(
        'default',
        {
          stages: {
            request: {
              activity: 'request-input',
              with: {},
              on: { needs_input: { then: 'await-human' } },
            },
          },
        },
        activities,
      ),
    ).toThrow(/invalid signal name.*needs_input/i);
  });

  it.each(['done', 'await-human', 'wait'])('rejects the reserved stage name %s', (reserved) => {
    expect(() =>
      compileWorkflow(
        'default',
        {
          stages: {
            [reserved]: {
              activity: 'implement',
              with: {},
              on: {
                done: { then: 'done', concludesWork: false },
                blocked: { then: 'await-human' },
              },
            },
          },
        },
        registry(),
      ),
    ).toThrow(/reserved stage name/i);
  });
});

it.each([1, 2, undefined])('accepts failing check repair with retry max %s', (max) => {
  expect(
    outcomeRouteConfigSchema.safeParse({
      then: 'wait',
      resourceTransitions: [
        {
          events: ['pr.checks-changed'],
          where: { checks: 'failing' },
          then: 'implement',
          ...(max === undefined ? {} : { retry: { max } }),
        },
      ],
    }).success,
  ).toBe(true);
});

it.each([0, 3, -1, 1.5])('rejects failing check retry max %s', (max) => {
  expect(
    outcomeRouteConfigSchema.safeParse({
      then: 'wait',
      resourceTransitions: [
        {
          events: ['pr.checks-changed'],
          where: { checks: 'failing' },
          then: 'implement',
          retry: { max },
        },
      ],
    }).success,
  ).toBe(false);
});
