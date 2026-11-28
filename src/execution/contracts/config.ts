import { z } from 'zod';
import { RunnerKind } from './vocabulary.js';

const isReservedFlag = (arg: string) => arg === '--output-format' || arg === '--resume';
const antigravityReservedFlags = new Set([
  '--output-format',
  '--input-format',
  '--resume',
  '--conversation',
  '--continue',
  '-r',
  '-c',
  '--print',
  '--prompt',
  '-p',
]);
const agentRunnerBase = {
  model: z.string().trim().min(1).optional(),
  effort: z.string().trim().min(1).optional(),
  runnerTimeouts: z
    .object({
      idleMs: z.number().int().positive().default(600_000),
      hardMs: z.number().int().positive().default(7_200_000),
      cancellationGraceMs: z.number().int().positive().default(30_000),
    })
    .strict()
    .prefault({}),
  args: z.array(z.string()).default([]),
};
const commandRunner = (kind: string) =>
  z
    .object({ kind: z.literal(kind), command: z.string().trim().min(1), ...agentRunnerBase })
    .strict();

export const executionConfigSchema = z
  .object({
    agentRunners: z
      .record(
        z.string().trim().min(1),
        z
          .discriminatedUnion('kind', [
            commandRunner(RunnerKind.ClaudeCli),
            commandRunner(RunnerKind.CodexCli),
            commandRunner(RunnerKind.CursorCli),
            commandRunner(RunnerKind.CopilotCli),
            commandRunner(RunnerKind.AntigravityCli),
            commandRunner(RunnerKind.Command),
            z.object({ kind: z.literal(RunnerKind.Fake), ...agentRunnerBase }).strict(),
          ])
          .refine(
            (value) =>
              !value.args.some((arg) =>
                value.kind === RunnerKind.AntigravityCli
                  ? antigravityReservedFlags.has(arg.split('=')[0] ?? arg) ||
                    antigravityReservedFlags.has(`-${arg.split('=')[0] ?? arg}`)
                  : isReservedFlag(arg),
              ),
            {
              message:
                'args must not override output or resume controls (or Antigravity print/input controls)',
            },
          ),
      )
      .default({}),
    runnerPools: z
      .record(z.string().trim().min(1), z.array(z.string().trim().min(1)).min(1))
      .default({}),
    defaultRunnerPool: z.string().trim().min(1),
    leaseDurationMs: z.number().int().positive().optional(),
    leaseRenewalIntervalMs: z.number().int().positive().optional(),
    maxAmbiguityReconciliationAttempts: z.number().int().positive().optional(),
    workspaceHooks: z
      .object({
        prepare: z
          .object({
            command: z.string().trim().min(1),
            timeoutMs: z.number().int().positive().default(300_000),
          })
          .strict()
          .optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export interface ExecutionConfig {
  readonly agentRunners?: Readonly<
    Record<
      string,
      {
        readonly kind: RunnerKind;
        readonly command?: string;
        readonly model?: string;
        readonly effort?: string;
        readonly runnerTimeouts: {
          readonly idleMs: number;
          readonly hardMs: number;
          readonly cancellationGraceMs: number;
        };
        readonly args: readonly string[];
      }
    >
  >;
  readonly runnerPools: Readonly<Record<string, readonly string[]>>;
  readonly defaultRunnerPool: string;
  readonly leaseDurationMs?: number;
  readonly leaseRenewalIntervalMs?: number;
  readonly maxAmbiguityReconciliationAttempts?: number;
  readonly workspaceHooks?: {
    readonly prepare?: {
      readonly command: string;
      readonly timeoutMs: number;
    };
  };
}
