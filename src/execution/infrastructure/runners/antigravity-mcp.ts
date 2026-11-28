import { mkdir, mkdtemp, open, rm, rmdir, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RunnerRequest } from '../../contracts/runner.js';
import { mcpServersConfig } from './mcp-config.js';

interface AntigravityRun {
  readonly temporaryDirectory?: string;
  readonly lock?: string;
  readonly config?: string;
}

export async function prepareAntigravity(request: RunnerRequest): Promise<AntigravityRun> {
  const hasMcp = (request.mcpServers?.length ?? 0) > 0;
  if (hasMcp && request.workspacePath === undefined) {
    const temporaryDirectory = await mkdtemp(join(tmpdir(), 'wake-agy-'));
    try {
      const directory = join(temporaryDirectory, '.agents');
      await mkdir(directory);
      await writeConfig(join(directory, 'mcp_config.json'), request);
      return { temporaryDirectory };
    } catch (error) {
      await cleanupAntigravity({ temporaryDirectory });
      throw error;
    }
  }
  if (request.workspacePath === undefined) return {};
  const directory = join(request.workspacePath, '.agents');
  await mkdir(directory, { recursive: true });
  const lock = join(directory, '.wake-agy-lock');
  // agy reads a fixed workspace file. Refuse overlapping runs rather than let
  // one invocation consume or remove another invocation's trusted servers.
  await mkdir(lock);
  const config = hasMcp ? join(directory, 'mcp_config.json') : undefined;
  try {
    if (config !== undefined) await writeConfig(config, request);
    return { lock, ...(config === undefined ? {} : { config }) };
  } catch (error) {
    await rmdir(lock);
    throw error;
  }
}

export async function cleanupAntigravity(run: AntigravityRun): Promise<void> {
  if (run.temporaryDirectory !== undefined) {
    await rm(run.temporaryDirectory, { recursive: true, force: true });
    return;
  }
  try {
    if (run.config !== undefined) await unlink(run.config);
  } finally {
    if (run.lock !== undefined) await rmdir(run.lock);
  }
}

async function writeConfig(path: string, request: RunnerRequest): Promise<void> {
  const file = await open(path, 'wx', 0o600);
  try {
    await file.writeFile(JSON.stringify(mcpServersConfig(request)));
  } catch (error) {
    await unlink(path);
    throw error;
  } finally {
    await file.close();
  }
}
