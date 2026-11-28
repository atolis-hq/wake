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
): Readonly<Record<string, boolean>> {
  const prsRead = pullRequests.status === 'fulfilled';
  const complete = (batch: PollBatch) => batch.complete && batch.succeeded;
  return {
    'poll:issues': topLevelComplete(issues, maximum),
    'poll:pull-requests': topLevelComplete(pullRequests, maximum),
    'poll:evidence': prsRead && complete(batches.pullRequests),
    'poll:reviews': prsRead && complete(batches.reviews),
    'poll:review-comments': prsRead && complete(batches.reviewComments),
    'poll:issue-comments':
      issues.status === 'fulfilled' && prsRead && complete(batches.issueComments),
  };
}
