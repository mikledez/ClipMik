/**
 * Incremental parser for FFmpeg `-progress pipe:1` output.
 *
 * FFmpeg writes blocks of `key=value` lines, each block ending with
 * `progress=continue` or `progress=end`. Chunks from the pipe can split lines
 * anywhere, so partial lines are buffered until their newline arrives.
 */

export interface FfmpegProgress {
  /** Output position in milliseconds, or null if FFmpeg has not reported one. */
  outTimeMs: number | null;
  /** True for the final block (`progress=end`). */
  done: boolean;
}

const MAX_PENDING_CHARS = 4096;

function parseMicroseconds(value: string): number | null {
  // FFmpeg reports `N/A` before the first frame; `out_time_ms` is historically
  // in microseconds too, despite its name.
  if (!/^-?\d+$/.test(value)) {
    return null;
  }
  const micros = Number(value);
  if (!Number.isFinite(micros) || micros < 0) {
    return null;
  }
  return Math.floor(micros / 1000);
}

function parseClock(value: string): number | null {
  const match = /^(\d+):(\d{2}):(\d{2}(?:\.\d+)?)$/.exec(value);
  if (match === null) {
    return null;
  }
  const [, hours, minutes, seconds] = match;
  return Math.floor(
    (Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds)) * 1000,
  );
}

/**
 * Return a function that accepts raw stdout chunks and calls `onProgress`
 * once per completed progress block.
 */
export function createFfmpegProgressParser(
  onProgress: (progress: FfmpegProgress) => void,
): (chunk: string) => void {
  let pending = '';
  let outTimeMs: number | null = null;

  return (chunk: string) => {
    pending += chunk;
    const lines = pending.split(/\r?\n/);
    pending = lines.pop() ?? '';
    // Never let a stream without newlines grow the buffer without bound.
    if (pending.length > MAX_PENDING_CHARS) {
      pending = '';
    }

    for (const line of lines) {
      const separator = line.indexOf('=');
      if (separator <= 0) {
        continue;
      }
      const key = line.slice(0, separator).trim();
      const value = line.slice(separator + 1).trim();

      if (key === 'out_time_us' || key === 'out_time_ms') {
        outTimeMs = parseMicroseconds(value) ?? outTimeMs;
      } else if (key === 'out_time') {
        outTimeMs = parseClock(value) ?? outTimeMs;
      } else if (key === 'progress') {
        onProgress({ outTimeMs, done: value === 'end' });
      }
    }
  };
}
