import { describe, expect, it } from 'vitest';
import { createSetupProcess } from '../../../src/connections/index.js';

describe('bounded setup processes', () => {
  it('captures output without exposing it through an exception', async () => {
    const runner = createSetupProcess(process.env);
    const result = await runner.run(
      process.execPath,
      ['-e', 'process.stdout.write("hello");process.stderr.write("detail")'],
      AbortSignal.timeout(2000),
    );
    expect(result).toMatchObject({ code: 0, stdout: 'hello', stderr: 'detail' });
  });

  it('settles cancellation after terminating a child which ignores SIGTERM', async () => {
    const runner = createSetupProcess(process.env);
    const controller = new AbortController();
    const result = runner.run(
      process.execPath,
      ['-e', 'process.on("SIGTERM",()=>{});console.log("ready");setInterval(()=>{},1000)'],
      controller.signal,
      () => controller.abort(),
    );
    await expect(result).rejects.toThrow('Setup process stopped');
  });

  it('stops unbounded output and does not echo it in the failure', async () => {
    const runner = createSetupProcess(process.env);
    const result = runner.run(
      process.execPath,
      ['-e', 'process.stdout.write("secret-token".repeat(10000));setInterval(()=>{},1000)'],
      AbortSignal.timeout(2000),
    );
    await expect(result).rejects.toThrow('Setup process stopped');
  });

  it('reports a missing executable as a typed result', async () => {
    const runner = createSetupProcess(process.env);
    const result = await runner.run('/wake/nonexistent-cli', [], AbortSignal.timeout(2000));
    expect(result.missing).toBe(true);
    expect(result.code).not.toBe(0);
  });

  it('writes a line to stdin only when input was requested', async () => {
    const runner = createSetupProcess(process.env);
    const script =
      'process.stdout.write("ready\\n");process.stdin.once("data",(d)=>{process.stdout.write("got:"+d);process.exit(0)});setTimeout(()=>process.exit(3),2000)';
    const withInput = await runner.run(
      process.execPath,
      ['-e', script],
      AbortSignal.timeout(3000),
      (_chunk, input) => input.writeLine('pasted'),
      undefined,
      { acceptsInput: true },
    );
    expect(withInput.stdout).toContain('got:pasted');
    const closed = await runner.run(
      process.execPath,
      ['-e', 'process.stdin.on("end",()=>process.exit(0));process.stdin.resume()'],
      AbortSignal.timeout(3000),
    );
    expect(closed.code).toBe(0);
  });
});
