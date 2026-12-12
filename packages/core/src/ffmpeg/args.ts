import { ValidationError } from '../errors';
import { getPreset } from '../presets';

/**
 * Pure builders for FFmpeg process arguments. The returned array is passed
 * directly to `child_process.spawn`; it is never joined into a shell string.
 */

export interface BuildClipArgsInput {
  inputPath: string;
  outputPath: string;
  startMs: number;
  /** Exclusive end of the clip, in milliseconds. */
  endMs: number;
  presetId: string;
  /** Absolute FFprobe stream index; when omitted, maps `0:v:0`. */
  videoStreamIndex?: number;
}

/** Convert milliseconds to the fixed-point seconds FFmpeg expects. */
export function formatSeconds(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) {
    throw new ValidationError('Duration must be a non-negative finite number');
  }
  return (ms / 1000).toFixed(6);
}

function assertPath(value: string, label: string): void {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new ValidationError(`${label} must be a non-empty path`);
  }
  // FFmpeg interprets a leading '-' as an option. Paths are passed after
  // option flags, so reject this defensively even though spawn is shell-free.
  if (value.startsWith('-')) {
    throw new ValidationError(`${label} must not begin with "-"`);
  }
}

export function buildClipArgs(input: BuildClipArgsInput): string[] {
  const { inputPath, outputPath, startMs, endMs, presetId, videoStreamIndex } = input;

  assertPath(inputPath, 'inputPath');
  assertPath(outputPath, 'outputPath');

  if (!Number.isFinite(startMs) || startMs < 0) {
    throw new ValidationError('startMs must be a non-negative finite number');
  }
  if (!Number.isFinite(endMs)) {
    throw new ValidationError('endMs must be a finite number');
  }
  if (endMs <= startMs) {
    throw new ValidationError('endMs must be greater than startMs');
  }

  let videoMap = '0:v:0';
  if (videoStreamIndex !== undefined) {
    if (!Number.isInteger(videoStreamIndex) || videoStreamIndex < 0) {
      throw new ValidationError('videoStreamIndex must be a non-negative integer');
    }
    videoMap = `0:${videoStreamIndex}`;
  }

  const preset = getPreset(presetId);
  const durationMs = endMs - startMs;

  return [
    '-hide_banner',
    '-nostdin',
    // Input-level seek: fast and accurate with modern FFmpeg for our use case.
    '-ss',
    formatSeconds(startMs),
    '-i',
    inputPath,
    '-t',
    formatSeconds(durationMs),
    '-map',
    videoMap,
    // The '?' makes the audio map optional, so silent sources still render.
    '-map',
    '0:a?',
    '-vf',
    preset.filter,
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '20',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '128k',
    '-movflags',
    '+faststart',
    '-progress',
    'pipe:1',
    '-nostats',
    // Explicit container: the output path may be a staging file without a
    // recognizable extension (e.g. `.part`).
    '-f',
    'mp4',
    '-y',
    outputPath,
  ];
}
