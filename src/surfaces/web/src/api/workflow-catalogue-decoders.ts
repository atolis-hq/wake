import { z } from 'zod';
import type {
  WorkflowDetailResponse,
  WorkflowSummariesResponse,
} from '../../../api/contracts/index.js';
import { decodeWorkflowDiagram } from './decoders.js';

const role = z.string();

const summaries = z.object({
  workflows: z.array(z.object({ name: z.string(), role })),
});

const detail = z.object({
  name: z.string(),
  role,
  definition: z.object({
    entry: z.string(),
    diagram: z.unknown(),
    stages: z.array(
      z.object({
        id: z.string(),
        activity: z.string(),
        workspace: z.string().optional(),
        runnerPool: z.string().optional(),
        routes: z.array(
          z.object({ outcome: z.string(), target: z.string(), concludesWork: z.boolean() }),
        ),
      }),
    ),
    children: z.array(z.string()),
    warnings: z.array(z.string()),
    recentInstances: z.array(
      z.object({ workflowInstanceId: z.string(), workItemKey: z.string(), status: z.string() }),
    ),
  }),
  startedBy: z.object({
    selectors: z.array(
      z.object({
        position: z.number(),
        match: z.record(z.string(), z.array(z.string())),
        matchMode: z.string(),
        shadowedBy: z.array(z.number()),
      }),
    ),
    triggers: z.array(
      z.object({
        id: z.string(),
        cron: z.string().optional(),
        events: z.array(z.string()).optional(),
        capacityAvailable: z.boolean().optional(),
        contextScope: z.string().optional(),
      }),
    ),
    isDefault: z.boolean(),
    parents: z.array(z.string()),
    flags: z.array(z.string()),
  }),
});

export const decodeWorkflowSummaries = (value: unknown): WorkflowSummariesResponse =>
  summaries.parse(value);

export function decodeWorkflowDetail(value: unknown): WorkflowDetailResponse {
  const parsed = detail.parse(value);
  return {
    ...parsed,
    definition: { ...parsed.definition, diagram: decodeWorkflowDiagram(parsed.definition.diagram) },
  };
}
