import { fileTypeFromBuffer, fileTypeFromFile, type FileTypeResult } from 'file-type';
import { MediaError } from '../errors';

/**
 * Imported-recording container pre-filter.
 *
 * Detection is content-based (`file-type`), not extension-based. This is only
 * a cheap gate before an imported recording is accepted; FFprobe is the real
 * validation, and a source becomes READY only after the worker probes it and
 * validates the stream layout.
 */

export const ALLOWED_VIDEO_EXTENSIONS = [
  'mp4',
  'mov',
  'm4v',
  'mkv',
  'webm',
  'mts',
  'flv',
] as const;
export type AllowedVideoExtension = (typeof ALLOWED_VIDEO_EXTENSIONS)[number];

export interface VideoContainer {
  ext: AllowedVideoExtension;
  mime: string;
}

export const MAX_CONTAINER_DETECTION_BYTES = 8192;

const ALLOWED = new Set<string>(ALLOWED_VIDEO_EXTENSIONS);

function toVideoContainer(result: FileTypeResult | undefined): VideoContainer {
  if (result === undefined) {
    throw new MediaError('Could not detect a supported video container');
  }
  if (!ALLOWED.has(result.ext)) {
    throw new MediaError(`Unsupported video container: .${result.ext}`);
  }
  return { ext: result.ext as AllowedVideoExtension, mime: result.mime };
}

export async function detectVideoContainerFromPath(path: string): Promise<VideoContainer> {
  if (typeof path !== 'string' || path.trim().length === 0) {
    throw new MediaError('path must be a non-empty path');
  }
  let result: FileTypeResult | undefined;
  try {
    result = await fileTypeFromFile(path);
  } catch (error) {
    throw new MediaError('Failed to read file while detecting video container', { cause: error });
  }
  return toVideoContainer(result);
}

export async function detectVideoContainerFromBuffer(buffer: Uint8Array): Promise<VideoContainer> {
  if (!(buffer instanceof Uint8Array) || buffer.length === 0) {
    throw new MediaError('buffer must be a non-empty Uint8Array');
  }
  // Only the container header is needed; never hand an entire upload buffer
  // to the detector.
  const header = buffer.length > MAX_CONTAINER_DETECTION_BYTES
    ? buffer.subarray(0, MAX_CONTAINER_DETECTION_BYTES)
    : buffer;
  let result: FileTypeResult | undefined;
  try {
    result = await fileTypeFromBuffer(header);
  } catch (error) {
    throw new MediaError('Failed to detect video container from buffer', { cause: error });
  }
  return toVideoContainer(result);
}
