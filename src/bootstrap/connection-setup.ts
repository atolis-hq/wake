import { acquireFileLock } from '@atolis-hq/eventing-filesystem';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  ConnectionSetupService,
  createSetupProcess,
  type CliSetupProcess,
} from '../connections/index.js';
import {
  createAntigravityConnectionAdapter,
  createClaudeConnectionAdapter,
  createCodexConnectionAdapter,
  createCopilotConnectionAdapter,
  createCursorConnectionAdapter,
  createRunnerUsageReaders,
  createRunnerUsageService,
  createUsageGateway,
  type RunnerUsageService,
} from '../execution/index.js';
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

const usageServices = new WeakMap<CompositionRoot, RunnerUsageService>();

/** Usage readers use the same runtime home as setup, so they read what Connections wrote. */
export function createRunnerUsage(options: {
  readonly environment: NodeJS.ProcessEnv;
  readonly fetch?: typeof fetch;
}) {
  return createRunnerUsageService({
    readers: createRunnerUsageReaders({
      environment: options.environment,
      gateway: createUsageGateway(options.fetch ? { fetch: options.fetch } : {}),
    }),
  });
}

export function runnerUsage(root: CompositionRoot) {
  let service = usageServices.get(root);
  if (!service) {
    service = createRunnerUsage({ environment: process.env });
    usageServices.set(root, service);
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
  const common = { process: setupProcess, environment: runtime, environmentVariables: environment };
  const codexHome = resolve(environment.CODEX_HOME || join(home, '.codex'));
  const copilotHome = resolve(environment.COPILOT_HOME || join(home, '.copilot'));
  const claudeHome = resolve(environment.CLAUDE_CONFIG_DIR || join(home, '.claude'));
  const cursorHome = resolve(join(environment.XDG_CONFIG_HOME || join(home, '.config'), 'cursor'));
  const antigravityHome = resolve(join(home, '.gemini', 'antigravity-cli'));
  // Each adapter is paired with the directory whose lock serialises its credential store.
  const registered = [
    [adapter, config],
    [createClaudeConnectionAdapter(common), claudeHome],
    [createCodexConnectionAdapter(common), codexHome],
    [createCursorConnectionAdapter(common), cursorHome],
    [
      createCopilotConnectionAdapter({
        ...common,
        credentialDirectory: copilotHome,
        plaintextTokenStorage: environment.HOME === '/home/wake',
      }),
      copilotHome,
    ],
    [createAntigravityConnectionAdapter(common), antigravityHome],
  ] as const;
  const stores = new Map(registered.map(([item, store]) => [item.description.id, store]));
  return new ConnectionSetupService(
    registered.map(([item]) => item),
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
