import { spawn } from 'node:child_process';
import { basename } from 'node:path';

import { MediaError } from '@clipmik/core';

export interface RunProcessOptions {
  command: string;
  args: readonly string[];
  signal?: AbortSignal;
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
  /** Maximum stdout bytes retained. Defaults to 10 MiB. Applies to stdout only. */
  maxBufferBytes?: number;
  /**
   * Whether stdout is retained in the result. Defaults to true. When false,
   * chunks are still passed to `onStdout` but `result.stdout` is empty and
   * stdout can never overflow.
   */
  retainStdout?: boolean;
}

export interface ProcessResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export type RunProcess = (options: RunProcessOptions) => Promise<ProcessResult>;

const DEFAULT_MAX_BUFFER_BYTES = 10 * 1024 * 1024;
const STDERR_KEEP_BYTES = 64 * 1024;
const STDERR_TAIL_CHARS = 2000;
const KILL_GRACE_MS = 2000;

/**
 * Spawn a child process without a shell and collect its output.
 *
 * The promise settles exactly once. On abort the child receives SIGTERM and,
 * if it has not exited after a short grace period, SIGKILL; the rejection
 * message includes "aborted" so callers can distinguish cancellation from a
 * genuine media failure.
 */
export function runProcess(options: RunProcessOptions): Promise<ProcessResult> {
  const { command, args, signal } = options;
  const maxBufferBytes = options.maxBufferBytes ?? DEFAULT_MAX_BUFFER_BYTES;
  const retainStdout = options.retainStdout ?? true;
  const commandName = basename(command);

  return new Promise<ProcessResult>((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortedError(commandName));
      return;
    }

    let settled = false;
    let aborted = false;
    let overflowed = false;
    let killTimer: NodeJS.Timeout | undefined;
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;

    let child;
    try {
      child = spawn(command, [...args], {
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (error) {
      reject(
        new MediaError(`Failed to start ${commandName}: ${toShortMessage(error)}`, {
          cause: error,
        }),
      );
      return;
    }

    const settle = (): void => {
      settled = true;
      if (killTimer !== undefined) {
        clearTimeout(killTimer);
        killTimer = undefined;
      }
      signal?.removeEventListener('abort', onAbort);
    };

    const emit = (
      onChunk: ((value: string) => void) | undefined,
      chunk: Buffer,
    ): void => {
      if (onChunk === undefined) {
        return;
      }
      try {
        onChunk(chunk.toString('utf8'));
      } catch {
        // Output callbacks are observational; they must not break the process.
      }
    };

    const appendStdout = (chunk: Buffer): void => {
      emit(options.onStdout, chunk);
      if (!retainStdout) {
        return;
      }
      if (stdoutBytes >= maxBufferBytes) {
        overflowed = true;
        return;
      }
      const remaining = maxBufferBytes - stdoutBytes;
      const kept = chunk.byteLength <= remaining ? chunk : chunk.subarray(0, remaining);
      stdoutChunks.push(kept);
      stdoutBytes += kept.byteLength;
      if (chunk.byteLength > remaining) {
        overflowed = true;
      }
    };

    // Keep only a bounded tail of stderr. Overflow is expected (FFmpeg emits
    // large warnings on long renders) and must never fail a run.
    const appendStderr = (chunk: Buffer): void => {
      emit(options.onStderr, chunk);
      stderrChunks.push(chunk);
      stderrBytes += chunk.byteLength;
      while (stderrBytes > STDERR_KEEP_BYTES) {
        const excess = stderrBytes - STDERR_KEEP_BYTES;
        const first = stderrChunks[0];
        if (first === undefined) {
          break;
        }
        if (first.byteLength <= excess) {
          stderrChunks.shift();
          stderrBytes -= first.byteLength;
        } else {
          stderrChunks[0] = first.subarray(excess);
          stderrBytes -= excess;
        }
      }
    };

    child.stdout?.on('data', (chunk: Buffer) => {
      appendStdout(chunk);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      appendStderr(chunk);
    });

    const onAbort = (): void => {
      if (settled) {
        return;
      }
      aborted = true;
      if (child.exitCode !== null || child.signalCode !== null) {
        return;
      }
      child.kill('SIGTERM');
      killTimer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) {
          child.kill('SIGKILL');
        }
      }, KILL_GRACE_MS);
      killTimer.unref?.();
    };

    signal?.addEventListener('abort', onAbort, { once: true });
    // Close the race between the initial check and listener registration.
    if (signal?.aborted) {
      onAbort();
    }

    child.on('error', (error) => {
      if (settled) {
        return;
      }
      settle();
      reject(
        new MediaError(`Failed to start ${commandName}: ${toShortMessage(error)}`, {
          cause: error,
        }),
      );
    });

    child.on('close', (code, closeSignal) => {
      if (settled) {
        return;
      }
      settle();

      const stdout = Buffer.concat(stdoutChunks).toString('utf8');
      const stderr = Buffer.concat(stderrChunks).toString('utf8');

      if (aborted) {
        reject(abortedError(commandName));
        return;
      }
      // Check the exit status before overflow: a non-zero exit is the more
      // useful diagnosis and its stderr tail must survive.
      if (code !== 0) {
        const exitDescription =
          code !== null ? `exit code ${code}` : `signal ${closeSignal ?? 'unknown'}`;
        const tail = stderr.slice(-STDERR_TAIL_CHARS).trim();
        const detail = tail.length > 0 ? `: ${tail}` : '';
        reject(
          new MediaError(`Command ${commandName} failed with ${exitDescription}${detail}`),
        );
        return;
      }
      if (overflowed) {
        reject(
          new MediaError(
            `Command ${commandName} produced more than ${maxBufferBytes} bytes of output`,
          ),
        );
        return;
      }

      resolve({ stdout, stderr, exitCode: code ?? 0 });
    });
  });
}

function abortedError(commandName: string): MediaError {
  return new MediaError(`Command ${commandName} was aborted`);
}

function toShortMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
