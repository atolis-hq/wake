import { spawn } from 'node:child_process';
import type { CliSetupProcess, SetupProcessInput } from '../contracts.js';

/** Dedicated bounded setup processes: no activity transcripts or raw error propagation. */
export function createSetupProcess(environment: NodeJS.ProcessEnv): CliSetupProcess {
  return {
    run(command, args, signal, output, overrides, options) {
      signal.throwIfAborted();
      return new Promise((resolve, reject) => {
        const child = spawn(command, [...args], {
          env: { ...environment, ...overrides },
          stdio: ['pipe', 'pipe', 'pipe'],
        });
        let stdout = '';
        let stderr = '';
        let missing = false;
        let overflow = false;
        let killTimer: ReturnType<typeof setTimeout> | undefined;
        const stop = () => {
          child.kill('SIGTERM');
          killTimer ??= setTimeout(() => child.kill('SIGKILL'), 1000);
        };
        const input: SetupProcessInput = {
          writeLine(text) {
            // A closed pipe means the CLI already ended; the close handler reports that.
            child.stdin.write(text + '\n', () => undefined);
          },
        };
        child.stdin.on('error', () => undefined);
        if (!options?.acceptsInput) child.stdin.end();
        const consume = (chunk: Buffer, error: boolean) => {
          if (overflow) return;
          const text = chunk.toString('utf8');
          if (error) stderr += text;
          else stdout += text;
          if (Buffer.byteLength(stdout) + Buffer.byteLength(stderr) > 65_536) {
            overflow = true;
            stdout = '';
            stderr = '';
            stop();
          } else output?.(text, input);
        };
        child.stdout.on('data', (chunk: Buffer) => consume(chunk, false));
        child.stderr.on('data', (chunk: Buffer) => consume(chunk, true));
        child.once('error', (error: NodeJS.ErrnoException) => {
          missing = error.code === 'ENOENT';
        });
        signal.addEventListener('abort', stop, { once: true });
        if (signal.aborted) stop();
        child.once('close', (code) => {
          signal.removeEventListener('abort', stop);
          clearTimeout(killTimer);
          if (signal.aborted || overflow) reject(new Error('Setup process stopped.'));
          else resolve({ code: code ?? 1, stdout, stderr, ...(missing ? { missing } : {}) });
        });
      });
    },
  };
}
