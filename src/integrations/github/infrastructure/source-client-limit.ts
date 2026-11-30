import type { GitHubRequestCoordinator } from './request-coordinator.js';
import type { GitHubSourceClient } from './source-contracts.js';

export function limitGitHubSourceClient(
  client: GitHubSourceClient,
  requests: GitHubRequestCoordinator,
): GitHubSourceClient {
  return {
    ...client,
    listIssues: (owner, repo, maxResults, since, filters) =>
      requests.run(() => client.listIssues(owner, repo, maxResults, since, filters)),
    listPullRequests: (owner, repo, maxResults) =>
      requests.run(() => client.listPullRequests(owner, repo, maxResults)),
    listCheckRunsForRef: (owner, repo, ref, maxResults) =>
      requests.run(() => client.listCheckRunsForRef(owner, repo, ref, maxResults)),
    getCombinedStatusForRef: (owner, repo, ref, maxResults) =>
      requests.run(() => client.getCombinedStatusForRef(owner, repo, ref, maxResults)),
    listPullRequestFiles: (owner, repo, pullNumber, maxResults) =>
      requests.run(() => client.listPullRequestFiles(owner, repo, pullNumber, maxResults)),
    listIssueComments: (owner, repo, issueNumber, pageSize, since, maxResults) =>
      requests.run(() =>
        client.listIssueComments(owner, repo, issueNumber, pageSize, since, maxResults),
      ),
    listReviews: (owner, repo, pullNumber, pageSize, maxResults) =>
      requests.run(() => client.listReviews(owner, repo, pullNumber, pageSize, maxResults)),
    ...(client.listReviewComments === undefined
      ? {}
      : {
          listReviewComments: (
            owner: string,
            repo: string,
            pullNumber: number,
            pageSize: number,
            maxResults?: number,
          ) =>
            requests.run(() =>
              client.listReviewComments!(owner, repo, pullNumber, pageSize, maxResults),
            ),
        }),
    ...(client.collaboratorPermission === undefined
      ? {}
      : {
          collaboratorPermission: (owner: string, repo: string, login: string) =>
            requests.run(() => client.collaboratorPermission!(owner, repo, login)),
        }),
  };
}
