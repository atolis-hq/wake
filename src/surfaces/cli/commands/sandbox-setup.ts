export interface SandboxSetupDependencies {
  readonly prompt: (message: string) => Promise<boolean>;
  readonly ensureSshKey: () => Promise<void>;
  readonly prepareCodexHome: () => Promise<void>;
  /** Uses the registered connection adapter and shared setup lifecycle. */
  readonly configureConnection: (connectionId: string) => Promise<void>;
  readonly log: (message: string) => void;
}

/** Configures the sandbox-owned credentials and git identity interactively. */
export async function runSandboxSetup(deps: SandboxSetupDependencies): Promise<void> {
  deps.log('Wake sandbox setup starting.');
  await deps.prepareCodexHome();
  await deps.ensureSshKey();

  if (await deps.prompt('Configure GitHub auth? [y/N]')) {
    deps.log(
      'Use a dedicated GitHub identity with only the repository access Wake needs when possible.',
    );
    await deps.configureConnection('github-cli');
  } else {
    deps.log('Skipping GitHub auth setup.');
  }

  if (await deps.prompt('Configure Claude auth? [y/N]'))
    await deps.configureConnection('claude-cli');
  else deps.log('Skipping Claude auth setup.');

  if (await deps.prompt('Configure Codex auth? [y/N]')) await deps.configureConnection('codex-cli');
  else deps.log('Skipping Codex auth setup.');

  if (await deps.prompt('Configure Cursor auth? [y/N]'))
    await deps.configureConnection('cursor-cli');
  else deps.log('Skipping Cursor auth setup.');

  if (await deps.prompt('Configure GitHub Copilot auth? [y/N]'))
    await deps.configureConnection('copilot-cli');
  else deps.log('Skipping GitHub Copilot auth setup.');

  if (await deps.prompt('Configure Antigravity auth? [y/N]'))
    await deps.configureConnection('antigravity-cli');
  else deps.log('Skipping Antigravity auth setup.');
}
