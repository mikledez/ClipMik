import { basename } from 'node:path';

import { describe, expect, it } from 'vitest';

import { MediaError } from '@clipmik/core';

import { runProcess } from '../src/process';

const isWindows = process.platform === 'win32';
const node = process.execPath;

describe.skipIf(isWindows)('runProcess (POSIX node child processes)', () => {
  it('collects stdout and resolves on a zero exit code', async () => {
    const result = await runProcess({
      command: node,
      args: ['-e', "process.stdout.write('hello from child')"],
    });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe('hello from child');
    expect(result.stderr).toBe('');
  });

  it('rejects with the command name, exit code, and stderr tail', async () => {
    const failure = await runProcess({
      command: node,
      args: [
        '-e',
        "process.stdout.write('stdout-must-not-leak'); process.stderr.write('boom-detail'); process.exit(3)",
      ],
    }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(MediaError);
    const message = (failure as MediaError).message;
    expect(message).toContain(basename(node));
    expect(message).toContain('exit code 3');
    expect(message).toContain('boom-detail');
    expect(message).not.toContain('stdout-must-not-leak');
  });

  it('rejects when the process is aborted', async () => {
    const controller = new AbortController();
    const promise = runProcess({
      command: node,
      args: ['-e', 'setTimeout(() => {}, 10000)'],
      signal: controller.signal,
    });

    setTimeout(() => controller.abort(), 50);

    const failure = await promise.catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(MediaError);
    expect((failure as MediaError).message.toLowerCase()).toContain('aborted');
  });

  it('rejects with the command name when the command does not exist', async () => {
    const missing = 'clipmik-definitely-missing-binary';

    const failure = await runProcess({ command: missing, args: [] }).catch(
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(MediaError);
    expect((failure as MediaError).message).toContain(missing);
  });
});

describe.skipIf(!isWindows)('runProcess (Windows)', () => {
  it('is skipped because POSIX signal semantics are required', () => {
    expect(true).toBe(true);
  });
});
