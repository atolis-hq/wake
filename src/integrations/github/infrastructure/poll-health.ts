import { defineClosedVocabulary, type ValueOf } from '../../../kernel/index.js';

export const GitHubPollQuery = defineClosedVocabulary({
  Issues: 'poll:issues',
  PullRequests: 'poll:pull-requests',
  Evidence: 'poll:evidence',
  Reviews: 'poll:reviews',
  ReviewComments: 'poll:review-comments',
  IssueComments: 'poll:issue-comments',
} as const);

export type GitHubPollQuery = ValueOf<typeof GitHubPollQuery>;

export interface PollFailure {
  readonly failureClass: string;
  readonly status?: number;
}

export interface PollQueryResult {
  readonly complete: boolean;
  readonly failures?: readonly PollFailure[];
}

export type PollQueryResults = Readonly<Partial<Record<GitHubPollQuery, PollQueryResult>>>;

export function pollFailure(reason: unknown): PollFailure {
  return {
    failureClass: reason instanceof Error ? reason.name : 'unknown error',
    ...(typeof reason === 'object' &&
    reason !== null &&
    'status' in reason &&
    typeof reason.status === 'number'
      ? { status: reason.status }
      : {}),
  };
}

export function pollFailureError(failures: readonly PollFailure[]): Error {
  const status =
    failures.find((failure) => [401, 403, 429].includes(failure.status ?? 0))?.status ??
    failures[0]?.status;
  return Object.assign(
    new Error(
      failures.length === 0
        ? 'incomplete poll'
        : failures
            .map(
              (failure) =>
                failure.failureClass + (failure.status === undefined ? '' : ` ${failure.status}`),
            )
            .join('; '),
    ),
    status === undefined ? {} : { status },
  );
}
