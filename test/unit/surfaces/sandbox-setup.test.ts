import { describe, expect, it, vi } from 'vitest';
import { runSandboxSetup } from '../../../src/surfaces/cli/commands/sandbox-setup.js';

describe('sandbox setup', () => {
  it('prepares persistent homes and configures GitHub CLI authentication when accepted', async () => {
    const runInteractive = vi.fn(async () => {});
    const prompt = vi.fn(async (message: string) => message.includes('GitHub'));
    const prepareCodexHome = vi.fn(async () => {});
    const ensureSshKey = vi.fn(async () => {});
    const configureRepositoryAccess = vi.fn(async () => {});

    await runSandboxSetup({
      prompt,
      runInteractive,
      prepareCodexHome,
      ensureSshKey,
      configureRepositoryAccess,
      log: vi.fn(),
    });

    expect(prepareCodexHome).toHaveBeenCalledOnce();
    expect(ensureSshKey).toHaveBeenCalledOnce();
    expect(runInteractive).not.toHaveBeenCalledWith('gh', expect.anything());
    expect(configureRepositoryAccess).toHaveBeenCalledOnce();
  });

  it('starts Antigravity interactively when selected', async () => {
    const runInteractive = vi.fn(async () => {});
    await runSandboxSetup({
      prompt: async (message) => message.includes('Antigravity'),
      runInteractive,
      prepareCodexHome: async () => {},
      ensureSshKey: async () => {},
      configureRepositoryAccess: async () => {},
      log: vi.fn(),
    });
    expect(runInteractive).toHaveBeenCalledExactlyOnceWith('agy', []);
  });

  it('does not configure a git identity when GitHub auth is skipped', async () => {
    const configureRepositoryAccess = vi.fn(async () => {});

    await runSandboxSetup({
      prompt: vi.fn(async () => false),
      runInteractive: vi.fn(async () => {}),
      prepareCodexHome: vi.fn(async () => {}),
      ensureSshKey: vi.fn(async () => {}),
      configureRepositoryAccess,
      log: vi.fn(),
    });

    expect(configureRepositoryAccess).not.toHaveBeenCalled();
  });
});
