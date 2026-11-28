import type { ApiDispatcher } from '../http-server.js';
import type { ApiApplications } from './applications.js';
import { dispatchCommand } from './commands.js';
import { dispatchConnection } from './connections.js';
import { dispatchRead } from './read.js';
import { problem } from './responses.js';
import { dispatchRunnerUsage } from './runner-usage.js';

export type {
  ApiApplications,
  ApiClearMaintenanceRequest,
  ApiCollectionPage,
  ApiCommandRequest,
  ApiResourceResult,
  ApiRunResolutionRequest,
  ApiSystemApplications,
  CollectionQuery,
} from './applications.js';

export function createApiDispatcher(applications: ApiApplications): ApiDispatcher {
  return {
    async dispatch(method, target, body, signal) {
      const url = new URL(target, 'http://wake.local');
      if (!url.pathname.startsWith('/api/')) return undefined;
      const connection = await dispatchConnection(applications, method, url, body);
      if (connection !== undefined) return connection;
      const usage = await dispatchRunnerUsage(applications, method, url);
      if (usage !== undefined) return usage;
      const response = await dispatchRead(applications, method, url, signal);
      if (response !== undefined) return response;
      if (method === 'POST') return dispatchCommand(applications, url, body);
      return problem(404, 'Not Found', `No route for ${url.pathname}`);
    },
  };
}
