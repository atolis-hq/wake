import { z } from 'zod';
import {
  ConnectionStatusValue,
  SetupInteractionKindValue,
  SetupPhaseValue,
} from '../../../api/contracts/connections.js';

const approvalUrlSchema = z
  .url()
  .max(16_384)
  .refine((value) => {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password;
  }, 'Approval links must use HTTPS without embedded credentials');

export const connectionCheckSchema = z.object({
  status: z.enum(ConnectionStatusValue),
  detail: z.string(),
  account: z.string().optional(),
  checkedAt: z.string(),
});
const sessionSchema = z.object({
  id: z.string(),
  connectionId: z.string(),
  phase: z.enum(SetupPhaseValue),
  startedAt: z.string(),
  finishedAt: z.string().optional(),
  detail: z.string().optional(),
  challenge: z
    .discriminatedUnion('kind', [
      z.object({
        kind: z.literal(SetupInteractionKindValue.DeviceCode),
        url: approvalUrlSchema,
        code: z
          .string()
          .min(1)
          .max(128)
          .regex(/^[A-Za-z0-9-]+$/),
      }),
      z.object({ kind: z.literal(SetupInteractionKindValue.BrowserLink), url: approvalUrlSchema }),
      z.object({
        kind: z.literal(SetupInteractionKindValue.CodeInput),
        url: approvalUrlSchema,
        label: z.string().min(1).max(80),
      }),
    ])
    .optional(),
});
const connectionSchema = z.object({
  id: z.string(),
  label: z.string(),
  environment: z.string(),
  canConnect: z.boolean(),
  setupDetail: z.string().optional(),
  recoveryDetail: z.string().optional(),
  check: connectionCheckSchema,
  session: sessionSchema.optional(),
});

export const decodeConnections = (value: unknown) => z.array(connectionSchema).parse(value);

export const decodeConnectionCheck = (value: unknown) => connectionCheckSchema.parse(value);

export const decodeSetupSession = (value: unknown) => sessionSchema.parse(value);

export type ConnectionView = z.infer<typeof connectionSchema>;

export type ConnectionSession = z.infer<typeof sessionSchema>;
