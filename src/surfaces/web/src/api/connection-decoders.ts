import { z } from 'zod';
import { ConnectionStatusValue, SetupPhaseValue } from '../../../api/contracts/connections.js';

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
    .object({
      url: z.literal('https://github.com/login/device'),
      code: z.string().regex(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/),
    })
    .optional(),
});
const connectionSchema = z.object({
  id: z.string(),
  label: z.string(),
  environment: z.string(),
  canConnect: z.boolean(),
  setupDetail: z.string().optional(),
  check: connectionCheckSchema,
  session: sessionSchema.optional(),
});

export const decodeConnections = (value: unknown) => z.array(connectionSchema).parse(value);

export const decodeConnectionCheck = (value: unknown) => connectionCheckSchema.parse(value);

export const decodeSetupSession = (value: unknown) => sessionSchema.parse(value);

export type ConnectionView = z.infer<typeof connectionSchema>;
export type ConnectionSession = z.infer<typeof sessionSchema>;
