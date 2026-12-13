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

  it('does not fail a successful run when stderr is large and keeps a bounded tail', async () => {
    const marker = 'END-OF-STDERR-MARKER';
    const script = [
      "const chunk = 'x'.repeat(65536);",
      'for (let i = 0; i < 80; i += 1) process.stderr.write(chunk);',
      `process.stderr.write(${JSON.stringify(marker)});`,
    ].join('');

    const result = await runProcess({
      command: node,
      args: ['-e', script],
      maxBufferBytes: 1024,
    });

    expect(result.exitCode).toBe(0);
    expect(Buffer.byteLength(result.stderr, 'utf8')).toBeLessThanOrEqual(64 * 1024);
    expect(result.stderr.endsWith(marker)).toBe(true);
  });

  it('reports the stderr tail when a large-stderr run exits non-zero', async () => {
    const marker = 'FAILURE-DETAIL-AT-END';
    const script = [
      "const chunk = 'x'.repeat(65536);",
      'for (let i = 0; i < 80; i += 1) process.stderr.write(chunk);',
      `process.stderr.write(${JSON.stringify(marker)});`,
      'process.exitCode = 4;',
    ].join('');

    const failure = await runProcess({
      command: node,
      args: ['-e', script],
      maxBufferBytes: 1024,
    }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(MediaError);
    const message = (failure as MediaError).message;
    expect(message).toContain('exit code 4');
    expect(message).toContain(marker);
  });

  it('rejects when stdout overflows with a zero exit code', async () => {
    const failure = await runProcess({
      command: node,
      args: ['-e', "process.stdout.write('z'.repeat(4096))"],
      maxBufferBytes: 64,
    }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(MediaError);
    expect((failure as MediaError).message).toContain('produced more than 64 bytes of output');
  });

  it('does not retain or overflow stdout when retainStdout is false', async () => {
    const total = 5 * 1024 * 1024;
    let received = 0;

    const result = await runProcess({
      command: node,
      args: ['-e', `process.stdout.write('y'.repeat(${total}))`],
      maxBufferBytes: 1024,
      retainStdout: false,
      onStdout: (chunk) => {
        received += Buffer.byteLength(chunk, 'utf8');
      },
    });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe('');
    expect(received).toBe(total);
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
