import { describe, expect, it, vi } from 'vitest';
import { runSandboxSetup } from '../../../src/surfaces/cli/commands/sandbox-setup.js';

describe('sandbox setup', () => {
  it('prepares persistent homes and configures GitHub CLI authentication when accepted', async () => {
    const prompt = vi.fn(async (message: string) => message.includes('GitHub auth'));
    const prepareCodexHome = vi.fn(async () => {});
    const ensureSshKey = vi.fn(async () => {});
    const configureConnection = vi.fn(async () => {});

    await runSandboxSetup({
      prompt,
      prepareCodexHome,
      ensureSshKey,
      configureConnection,
      log: vi.fn(),
    });

    expect(prepareCodexHome).toHaveBeenCalledOnce();
    expect(ensureSshKey).toHaveBeenCalledOnce();
    expect(configureConnection).toHaveBeenCalledExactlyOnceWith('github-cli');
  });

  it('uses the shared setup lifecycle for Codex when selected', async () => {
    const configureConnection = vi.fn(async () => {});
    await runSandboxSetup({
      prompt: async (message) => message.includes('Codex'),
      prepareCodexHome: async () => {},
      ensureSshKey: async () => {},
      configureConnection,
      log: vi.fn(),
    });
    expect(configureConnection).toHaveBeenCalledExactlyOnceWith('codex-cli');
  });

  it('uses the shared lifecycle for every remaining CLI when selected', async () => {
    for (const [name, id] of [
      ['Claude', 'claude-cli'],
      ['Cursor', 'cursor-cli'],
      ['Copilot', 'copilot-cli'],
      ['Antigravity', 'antigravity-cli'],
    ] as const) {
      const configureConnection = vi.fn(async () => {});
      await runSandboxSetup({
        prompt: async (message) => message.includes(name),
        prepareCodexHome: async () => {},
        ensureSshKey: async () => {},
        configureConnection,
        log: vi.fn(),
      });
      expect(configureConnection).toHaveBeenCalledExactlyOnceWith(id);
    }
  });

  it('does not configure a git identity when GitHub auth is skipped', async () => {
    const configureConnection = vi.fn(async () => {});

    await runSandboxSetup({
      prompt: vi.fn(async () => false),
      prepareCodexHome: vi.fn(async () => {}),
      ensureSshKey: vi.fn(async () => {}),
      configureConnection,
      log: vi.fn(),
    });

    expect(configureConnection).not.toHaveBeenCalled();
  });
});
