import { acquireFileLock } from '@atolis-hq/eventing-filesystem';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  ConnectionSetupService,
  createSetupProcess,
  type CliSetupProcess,
} from '../connections/index.js';
import { createCodexConnectionAdapter } from '../execution/index.js';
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
  const setupProcess = options.process ?? createSetupProcess(environment);
  const runtime = `${environment.HOME === '/home/wake' ? 'Sandbox' : 'Current runtime'} (${home})`;
  const adapter = createConnectionAdapter({
    process: setupProcess,
    environment: runtime,
    environmentVariables: environment,
  });
  const runnerAdapter = createCodexConnectionAdapter({
    process: setupProcess,
    environment: runtime,
    environmentVariables: environment,
  });
  const stores = new Map([
    [adapter.description.id, config],
    [runnerAdapter.description.id, resolve(environment.CODEX_HOME || join(home, '.codex'))],
  ]);
  return new ConnectionSetupService(
    [adapter, runnerAdapter],
    {
      async acquire(connectionId) {
        // No age-based stealing: a crashed parent can leave a still-running auth child.
        const store = stores.get(connectionId);
        if (!store) throw new Error('Unregistered credential store.');
        const lease = await acquireFileLock(join(store, '.wake-setup.lock'));
        return lease.acquired ? lease : undefined;
      },
    },
    { id: randomUUID },
  );
}
