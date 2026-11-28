import { GitHubPollQuery, pollFailure, type PollQueryResults } from './poll-health.js';
import { timestampsValid, type PollBatch } from './poll-watermark.js';

type Timestamped = { readonly updated_at: string };

function topLevelComplete(result: PromiseSettledResult<readonly Timestamped[]>, maximum: number) {
  return (
    result.status === 'fulfilled' && timestampsValid(result.value) && result.value.length < maximum
  );
}

export function pollCompletion(
  issues: PromiseSettledResult<readonly Timestamped[]>,
  pullRequests: PromiseSettledResult<readonly Timestamped[]>,
  maximum: number,
  batches: {
    pullRequests: PollBatch;
    reviews: PollBatch;
    reviewComments: PollBatch;
    issueComments: PollBatch;
  },
): PollQueryResults {
  const prsRead = pullRequests.status === 'fulfilled';
  const complete = (batch: PollBatch) => ({
    complete: prsRead && batch.complete && batch.succeeded,
    failures: batch.failures ?? [],
  });
  return {
    [GitHubPollQuery.Issues]: {
      complete: topLevelComplete(issues, maximum),
      failures: 'reason' in issues ? [pollFailure(issues.reason)] : [],
    },
    [GitHubPollQuery.PullRequests]: {
      complete: topLevelComplete(pullRequests, maximum),
      failures: 'reason' in pullRequests ? [pollFailure(pullRequests.reason)] : [],
    },
    [GitHubPollQuery.Evidence]: complete(batches.pullRequests),
    [GitHubPollQuery.Reviews]: complete(batches.reviews),
    [GitHubPollQuery.ReviewComments]: complete(batches.reviewComments),
    [GitHubPollQuery.IssueComments]: {
      ...complete(batches.issueComments),
      complete:
        issues.status === 'fulfilled' &&
        prsRead &&
        batches.issueComments.complete &&
        batches.issueComments.succeeded,
    },
  };
}
