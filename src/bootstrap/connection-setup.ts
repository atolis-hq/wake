import { acquireFileLock } from '@atolis-hq/eventing-filesystem';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  ConnectionSetupService,
  createSetupProcess,
  type CliSetupProcess,
} from '../connections/index.js';
import { createConnectionAdapter } from '../integrations/index.js';
import type { CompositionRoot } from './composition-root.js';

const services = new WeakMap<CompositionRoot, ConnectionSetupService>();

export function connectionSetup(root: CompositionRoot) {
  let service = services.get(root);
  if (!service) {
    service = createConnectionSetup({ environment: process.env });
    services.set(root, service);
  }
  return service;
}

/** Credentials use the current runtime home, including when UI is sandbox-delegated. */
export function createConnectionSetup(options: {
  readonly environment: NodeJS.ProcessEnv;
  readonly process?: CliSetupProcess;
}) {
  const environment = { ...options.environment };
  const home = environment.HOME ?? homedir();
  const config = resolve(
    environment.GH_CONFIG_DIR || join(environment.XDG_CONFIG_HOME || join(home, '.config'), 'gh'),
  );
  const adapter = createConnectionAdapter({
    process: options.process ?? createSetupProcess(environment),
    environment: `${environment.HOME === '/home/wake' ? 'Sandbox' : 'Current runtime'} (${home})`,
    environmentVariables: environment,
  });
  return new ConnectionSetupService(
    [adapter],
    {
      async acquire() {
        // No age-based stealing: a crashed parent can leave a still-running auth child.
        const lease = await acquireFileLock(join(config, '.wake-setup.lock'));
        return lease.acquired ? lease : undefined;
      },
    },
    { id: randomUUID },
  );
}
