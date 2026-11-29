import {
  ActivityOutcomeKind,
  BuiltInActivityName,
  type ActivityRegistry,
} from '../../activities/index.js';
import type { CompiledStage } from '../contracts/config.js';
import type { StageName } from '../contracts/identifiers.js';
import { WorkflowRole } from '../contracts/vocabulary.js';

export interface WorkflowCompileDiagnostic {
  readonly workflow: string;
  readonly stage: string;
  readonly outcome: string;
  readonly role: WorkflowRole;
  readonly message: string;
}

const isUnscopedPullRequestActivity = (stage: CompiledStage) =>
  (stage.activity === BuiltInActivityName.PullRequestApprove ||
    stage.activity === BuiltInActivityName.PullRequestMerge) &&
  !(typeof stage.with === 'object' && stage.with !== null && 'scope' in stage.with);

export function reportUnroutedOutcomes(
  workflow: string,
  stages: Readonly<Record<StageName, CompiledStage>>,
  activities: ActivityRegistry,
  report: (diagnostic: WorkflowCompileDiagnostic) => void,
  role: WorkflowRole = WorkflowRole.Root,
): void {
  for (const [stage, configured] of Object.entries(stages)) {
    for (const outcome of activities.describe(configured.activity).outcomeKinds) {
      if (Object.hasOwn(configured.on, outcome)) continue;
      // Only parent delivery scope can produce the built-in PR integrated outcome.
      if (outcome === ActivityOutcomeKind.Integrated && isUnscopedPullRequestActivity(configured))
        continue;
      if (configured.intentionallyUnroutedOutcomes?.includes(outcome)) continue;
      report({
        workflow,
        stage,
        outcome,
        role,
        message: `Workflow "${workflow}" stage "${stage}": declared outcome "${outcome}" has no route.`,
      });
    }
  }
}
