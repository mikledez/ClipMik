import { MediaError } from '../errors';

/**
 * Pure FFprobe argument builder and JSON parser. This module never spawns a
 * process; the worker owns execution so it can be retried and tested
 * independently.
 */

export function buildProbeArgs(inputPath: string): string[] {
  if (typeof inputPath !== 'string' || inputPath.trim().length === 0) {
    throw new MediaError('inputPath must be a non-empty path');
  }
  if (inputPath.startsWith('-')) {
    throw new MediaError('inputPath must not begin with "-"');
  }
  return [
    '-v',
    'error',
    '-print_format',
    'json',
    '-show_format',
    '-show_streams',
    inputPath,
  ];
}

export interface ProbeStream {
  index?: number;
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  duration?: string;
  disposition?: {
    attached_pic?: number;
    default?: number;
  };
}

export interface ProbeFormat {
  duration?: string;
  format_name?: string;
  size?: string;
}

export interface ProbeJson {
  streams?: ProbeStream[];
  format?: ProbeFormat;
}

export interface ProbeResult {
  durationMs: number;
  width: number;
  height: number;
  hasVideo: boolean;
  videoCodec: string | null;
  /** Absolute FFprobe stream index of the selected video stream. */
  videoStreamIndex: number;
  hasAudio: boolean;
  audioCodec: string | null;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return undefined;
  }
  return value as Record<string, unknown>;
}

function parseDurationMs(raw: unknown): number | undefined {
  const value =
    typeof raw === 'string' ? Number.parseFloat(raw) : typeof raw === 'number' ? raw : Number.NaN;
  if (!Number.isFinite(value) || value <= 0) {
    return undefined;
  }
  const rounded = Math.round(value * 1000);
  // A sub-millisecond duration rounds to zero and cannot produce a real clip;
  // report it as missing so the caller can fall back to the stream duration.
  return rounded > 0 ? rounded : undefined;
}

function isAttachedPicture(stream: Record<string, unknown>): boolean {
  const disposition = asRecord(stream.disposition);
  return disposition?.attached_pic === 1;
}

function isDefaultStream(stream: Record<string, unknown>): boolean {
  const disposition = asRecord(stream.disposition);
  return disposition?.default === 1;
}

/**
 * Parse `ffprobe -print_format json -show_format -show_streams` output.
 * Throws `MediaError` when the payload is malformed, lacks a real video stream,
 * or has no usable duration/dimensions.
 */
export function parseProbeJson(json: unknown): ProbeResult {
  let parsed: unknown = json;

  if (typeof json === 'string') {
    try {
      parsed = JSON.parse(json);
    } catch (error) {
      throw new MediaError('FFprobe returned invalid JSON', { cause: error });
    }
  }

  const root = asRecord(parsed);
  if (root === undefined) {
    throw new MediaError('FFprobe returned an unexpected payload');
  }

  const rawStreams = root.streams;
  if (!Array.isArray(rawStreams)) {
    throw new MediaError('FFprobe output is missing streams');
  }

  const streams = rawStreams
    .map(asRecord)
    .filter((stream): stream is Record<string, unknown> => stream !== undefined);

  // MP4/MOV cover art appears as a video stream with attached_pic=1. Ignore it
  // and prefer the stream flagged as default, otherwise the first real video.
  const realVideoStreams = streams.filter(
    (stream) => stream.codec_type === 'video' && !isAttachedPicture(stream),
  );
  const videoStream = realVideoStreams.find(isDefaultStream) ?? realVideoStreams[0];
  if (videoStream === undefined) {
    throw new MediaError('No real video stream found');
  }

  const rawIndex = videoStream.index;
  if (typeof rawIndex !== 'number' || !Number.isInteger(rawIndex) || rawIndex < 0) {
    throw new MediaError('Selected video stream is missing a valid index');
  }
  const videoStreamIndex = rawIndex;

  const videoCodec = typeof videoStream.codec_name === 'string' ? videoStream.codec_name : null;

  const width = videoStream.width;
  const height = videoStream.height;
  if (
    typeof width !== 'number' ||
    !Number.isFinite(width) ||
    width <= 0 ||
    typeof height !== 'number' ||
    !Number.isFinite(height) ||
    height <= 0
  ) {
    throw new MediaError('Video stream is missing valid dimensions');
  }

  const format = asRecord(root.format);
  const formatDurationMs = parseDurationMs(format?.duration);
  const streamDurationMs = parseDurationMs(videoStream.duration);
  // Prefer the container duration, but fall back to the selected video stream
  // when the format duration is absent, invalid, or zero.
  const durationMs = formatDurationMs ?? streamDurationMs;
  if (durationMs === undefined || durationMs <= 0) {
    throw new MediaError('Source duration is missing or invalid');
  }

  const audioStream = streams.find((stream) => stream.codec_type === 'audio');

  return {
    durationMs,
    width,
    height,
    hasVideo: true,
    videoCodec,
    videoStreamIndex,
    hasAudio: audioStream !== undefined,
    audioCodec:
      audioStream !== undefined && typeof audioStream.codec_name === 'string'
        ? audioStream.codec_name
        : null,
  };
}
