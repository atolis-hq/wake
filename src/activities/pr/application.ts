import {
  WrongExpectedSequenceError,
  type CommandContext,
  type EventJournal,
} from '@atolis-hq/eventing';
import {
  resourceStream,
  type ResourceService,
  type ResourceStreamRef,
} from '../../resources/index.js';
import { workItemStream, type WorkItemStreamRef, type WorkService } from '../../work/index.js';
import {
  ActivityEventType,
  selectActivityEvent,
  type ActivityEvent,
  type ActivityFactEventData,
} from '../contracts/events.js';
import { ActivityResourceRole } from '../contracts/vocabulary.js';
import { isReviewAuthorized } from '../review/authorization.js';
import { isPullRequestLikeResource } from './capability.js';
import { sameCheckEvidence } from './check-evidence.js';
import type {
  AcceptReviewSignal,
  ObservePullRequest,
  PullRequestAuthorityInput,
  PullRequestAuthorityOptions,
  PullRequestResourceView,
  PullRequestView,
  RequestChangesSignal,
} from './contracts.js';
import {
  checksChanged,
  discovered,
  mergeAuthorized,
  mergeDenied,
  reviewAcceptanceSignalRecorded,
  reviewAccepted,
  reviewChangesRequested,
  reviewRejected,
  revisionChanged,
  stateChanged,
} from './event-data.js';
import { decidePullRequestAuthority } from './policy.js';
import { acceptedReviewSignalProjection, pullRequestProjection } from './projection.js';
import { PullRequestDenialCode } from './vocabulary.js';

export interface PullRequestService {
  observe(command: ObservePullRequest, context: CommandContext): Promise<PullRequestView>;
  acceptReviewSignal(command: AcceptReviewSignal, context: CommandContext): Promise<void>;
  requestChangesSignal(command: RequestChangesSignal, context: CommandContext): Promise<void>;
  authorizeMerge(
    workItemId: ObservePullRequest['workItemId'],
    context: CommandContext,
  ): Promise<boolean>;
  decideAuthority(
    workItemId: ObservePullRequest['workItemId'],
    options: PullRequestAuthorityOptions,
  ): Promise<ReturnType<typeof decidePullRequestAuthority>>;
  authorityInput(workItemId: ObservePullRequest['workItemId']): Promise<PullRequestAuthorityInput>;
  get(resourceId: ObservePullRequest['resourceId']): Promise<PullRequestView | null>;
  factsFor(resourceId: ObservePullRequest['resourceId']): Promise<readonly ActivityEvent[]>;
}

export function createPullRequestService(
  journal: EventJournal,
  work: WorkService,
  resources: ResourceService,
): PullRequestService {
  return new JournalPullRequestService(journal, work, resources);
}

class JournalPullRequestService implements PullRequestService {
  constructor(
    private readonly journal: EventJournal,
    private readonly work: WorkService,
    private readonly resources: ResourceService,
  ) {}

  async get(resourceId: ObservePullRequest['resourceId']): Promise<PullRequestView | null> {
    const events = await this.journal.readStream(resourceStream(resourceId));
    return events.reduce(
      (view, event) => pullRequestProjection.project(view, event),
      pullRequestProjection.initial(resourceId),
    );
  }

  async factsFor(resourceId: ObservePullRequest['resourceId']): Promise<readonly ActivityEvent[]> {
    const events = await this.journal.readStream(resourceStream(resourceId));
    return events.map(selectActivityEvent).filter(isPresent);
  }

  async observe(command: ObservePullRequest, context: CommandContext): Promise<PullRequestView> {
    if (!(await this.hasVerifiedPrimaryCorrelation(command)))
      throw new Error('Pull request lacks verified primary correlation');
    if ((await this.work.get(command.workItemId)) === null)
      throw new Error('Pull request WorkItem missing');

    if (
      command.checkEvidence !== undefined &&
      (command.checkEvidence.headRevision !== command.headRevision ||
        command.checkEvidence.baseRevision !== command.baseRevision)
    )
      throw new Error('Check evidence must match the observed head and base');
    const current = await this.get(command.resourceId);
    if (current === null) {
      await this.append(command.resourceId, discovered(command, context));
    } else {
      await this.appendObservationChanges(current, command, context);
    }
    const view = await this.get(command.resourceId);
    if (view === null) throw new Error('Pull request observation was not recorded');
    return view;
  }

  async acceptReviewSignal(command: AcceptReviewSignal, context: CommandContext): Promise<void> {
    const rejection = await this.reviewRejection(command.resourceId, command.revision);
    if (rejection !== null) {
      await this.append(command.resourceId, reviewRejected(command.resourceId, rejection, context));
      return;
    }
    const signal = reviewAcceptanceSignalRecorded(command, context);
    const outcome = isReviewAuthorized(command)
      ? reviewAccepted(command, context)
      : reviewRejected(command.resourceId, PullRequestDenialCode.UntrustedActor, context);
    await this.append(command.resourceId, [signal, outcome]);
  }

  async requestChangesSignal(
    command: RequestChangesSignal,
    context: CommandContext,
  ): Promise<void> {
    const rejection = await this.reviewRejection(command.resourceId, command.revision);
    await this.append(
      command.resourceId,
      rejection === null
        ? reviewChangesRequested(command, context)
        : reviewRejected(command.resourceId, rejection, context),
    );
  }

  async authorizeMerge(
    workItemId: ObservePullRequest['workItemId'],
    context: CommandContext,
  ): Promise<boolean> {
    const input = await this.authorityInput(workItemId);
    const prior = await this.priorMergeDecision(context.commandId, input, workItemId);
    if (prior !== null) return prior;
    const decision = decidePullRequestAuthority(input);
    if (decision.allowed) {
      const stream = resourceStream(decision.resourceId);
      await this.appendStream(stream, mergeAuthorized(decision.revision, context));
      return true;
    }
    const stream = denialStream(input, workItemId);
    await this.appendStream(stream, mergeDenied(decision.reason, context));
    return false;
  }

  async decideAuthority(
    workItemId: ObservePullRequest['workItemId'],
    options: PullRequestAuthorityOptions,
  ): Promise<ReturnType<typeof decidePullRequestAuthority>> {
    return decidePullRequestAuthority(await this.authorityInput(workItemId), options);
  }

  private async appendObservationChanges(
    current: PullRequestView,
    command: ObservePullRequest,
    context: CommandContext,
  ): Promise<void> {
    const revisionHasChanged =
      current.headRevision !== command.headRevision ||
      current.baseRevision !== command.baseRevision;
    if (revisionHasChanged)
      await this.append(command.resourceId, revisionChanged(command, context));
    if (
      current.state !== command.state ||
      current.mergeRevision !== command.mergeRevision ||
      current.mergeability !== command.mergeability ||
      (revisionHasChanged && command.mergeability !== undefined)
    )
      await this.append(command.resourceId, stateChanged(command, context));
    if (
      revisionHasChanged ||
      current.checks !== command.checks ||
      !sameCheckEvidence(current.checkEvidence, command.checkEvidence)
    )
      await this.append(command.resourceId, checksChanged(command, context));
  }

  private async append(
    resourceId: ObservePullRequest['resourceId'],
    event: ActivityFactEventData | readonly ActivityFactEventData[],
  ): Promise<void> {
    const stream = resourceStream(resourceId);
    await this.appendStream(stream, event);
  }

  private async appendStream(
    stream: ResourceStreamRef | WorkItemStreamRef,
    event: ActivityFactEventData | readonly ActivityFactEventData[],
  ): Promise<void> {
    const events = Array.isArray(event) ? event : [event];
    // The length is only a concurrency token: other processors (e.g. run publication) append to
    // the same resource stream, so losing the read-to-append race re-reads instead of failing.
    for (let attempt = 1; ; attempt += 1) {
      try {
        await this.journal.appendToStream(
          stream,
          (await this.journal.readStream(stream)).length,
          events,
        );
        return;
      } catch (error) {
        if (!(error instanceof WrongExpectedSequenceError) || attempt >= 3) throw error;
      }
    }
  }

  // Decisions are appended to the Work item's PR-like resource stream, or the
  // Work item stream when it has none, with an event id derived from the
  // command, so a replay is found by reading just those streams.
  private async priorMergeDecision(
    commandId: string,
    input: PullRequestAuthorityInput,
    workItemId: ObservePullRequest['workItemId'],
  ): Promise<boolean | null> {
    const streams = [
      workItemStream(workItemId),
      ...input.resources
        .filter((entry) => isPullRequestLikeResource(entry.resource.capabilities))
        .map((entry) => resourceStream(entry.resource.resourceId)),
    ];
    const authorized = `${commandId}:${ActivityEventType.PrMergeAuthorized}`;
    const denied = `${commandId}:${ActivityEventType.PrMergeDenied}`;
    let decision: boolean | null = null;
    for (const stream of streams)
      for (const event of await this.journal.readStream(stream)) {
        if (event.event.eventId === authorized) return true;
        if (event.event.eventId === denied) decision = false;
      }
    return decision;
  }

  private async hasVerifiedPrimaryCorrelation(command: ObservePullRequest): Promise<boolean> {
    const resource = await this.resources.get(command.resourceId);
    if (
      resource === null ||
      !isPullRequestLikeResource(resource.capabilities) ||
      resource.primaryCorrelationConflict !== undefined
    )
      return false;
    const correlations = await this.resources.correlations(command.resourceId);
    const primary = correlations.filter((value) => value.role === ActivityResourceRole.Primary);
    return primary.length === 1 && primary[0]?.workItemId === command.workItemId;
  }

  private async reviewRejection(
    resourceId: ObservePullRequest['resourceId'],
    revision: string,
  ): Promise<PullRequestDenialCode | null> {
    const resource = await this.resources.get(resourceId);
    const view = await this.get(resourceId);
    if (resource === null || !isPullRequestLikeResource(resource.capabilities) || view === null)
      return PullRequestDenialCode.MissingResource;
    const correlations = await this.resources.correlations(resourceId);
    if (
      resource.primaryCorrelationConflict !== undefined ||
      correlations.filter((value) => value.role === ActivityResourceRole.Primary).length !== 1
    )
      return PullRequestDenialCode.CorrelationConflict;
    return view.headRevision === revision ? null : PullRequestDenialCode.StaleApproval;
  }

  async authorityInput(
    workItemId: ObservePullRequest['workItemId'],
  ): Promise<PullRequestAuthorityInput> {
    // Capture before reading views so a concurrent append remains visible to catch-up.
    const workStream = workItemStream(workItemId);
    const workVersion = (await this.journal.readStream(workStream)).length;
    const correlations = await this.resources.correlationsForWork(workItemId);
    const snapshots = await Promise.all(
      correlations.map(async ({ resourceId }) => {
        const stream = resourceStream(resourceId);
        return { resourceId, stream, events: await this.journal.readStream(stream) };
      }),
    );
    const observed = [
      { stream: workStream, version: workVersion },
      ...snapshots.map(({ stream, events }) => ({ stream, version: events.length })),
    ];
    const eventsByResource = new Map(
      snapshots.map(({ resourceId, events }) => [resourceId, events]),
    );
    const entries = await Promise.all(
      correlations.map(async ({ resourceId }) => this.resourceEntry(resourceId)),
    );
    const resources = entries.filter(isPresent);
    const pullRequests = resources
      .map(({ resource }) =>
        eventsByResource
          .get(resource.resourceId)!
          .reduce(
            (view, event) => pullRequestProjection.project(view, event),
            pullRequestProjection.initial(resource.resourceId),
          ),
      )
      .filter(isPresent);
    const acceptedSignals = resources.flatMap(({ resource }) =>
      eventsByResource
        .get(resource.resourceId)!
        .reduce(
          (view, event) => acceptedReviewSignalProjection.project(view, event),
          acceptedReviewSignalProjection.initial(resource.resourceId),
        ),
    );
    return {
      observed,
      work: await this.work.get(workItemId),
      resources,
      pullRequests,
      acceptedSignals,
    };
  }

  private async resourceEntry(
    resourceId: ObservePullRequest['resourceId'],
  ): Promise<PullRequestResourceView | null> {
    const resource = await this.resources.get(resourceId);
    if (resource === null) return null;
    return { resource, correlations: await this.resources.correlations(resourceId) };
  }
}

function isPresent<Value>(value: Value | null): value is Value {
  return value !== null;
}

function denialStream(
  input: PullRequestAuthorityInput,
  workItemId: ObservePullRequest['workItemId'],
): ResourceStreamRef | WorkItemStreamRef {
  const resource = input.resources.find((entry) =>
    isPullRequestLikeResource(entry.resource.capabilities),
  );
  return resource === undefined
    ? workItemStream(workItemId)
    : resourceStream(resource.resource.resourceId);
}
