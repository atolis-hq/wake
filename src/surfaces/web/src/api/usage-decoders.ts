import { z } from 'zod';
import {
  RunnerUsageReasonValue,
  RunnerUsageStateValue,
} from '../../../api/contracts/runner-usage.js';

const usageWindow = z.object({
  label: z.string(),
  percentUsed: z.number(),
  resetsAt: z.string().optional(),
  windowSeconds: z.number().optional(),
});
const balance = z.object({
  label: z.string(),
  unit: z.string(),
  used: z.number().optional(),
  remaining: z.number().optional(),
  limit: z.number().optional(),
  resetsAt: z.string().optional(),
});
const report = z.discriminatedUnion('state', [
  z.object({
    state: z.literal(RunnerUsageStateValue.Available),
    connectionId: z.string(),
    readAt: z.string(),
    plan: z.string().optional(),
    windows: z.array(usageWindow),
    balances: z.array(balance),
    details: z.array(z.object({ label: z.string(), value: z.string() })),
  }),
  z.object({
    state: z.literal(RunnerUsageStateValue.Unavailable),
    connectionId: z.string(),
    readAt: z.string(),
    reason: z.enum(RunnerUsageReasonValue),
    detail: z.string(),
    until: z.string().optional(),
  }),
]);

export const decodeRunnerUsage = (value: unknown) => z.array(report).parse(value);

export type RunnerUsageView = z.infer<typeof report>;
