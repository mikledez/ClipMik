import { StorageError, ValidationError } from '../errors';

/**
 * Storage key helpers. Keys are always POSIX-style relative paths inside the
 * storage root; they never contain `..`, backslashes, absolutes, or the
 * reserved `.staging` prefix.
 */

const ALLOWED_FILENAME_CHARS = /[^A-Za-z0-9._-]+/g;
const MAX_FILENAME_LENGTH = 120;
const ID_PATTERN = /^[a-z0-9_-]+$/;

/**
 * Convert an untrusted upload filename into a safe last path segment.
 * Keeps ASCII letters, digits, dots, underscores, and dashes; strips leading
 * dots; caps the length; and falls back to `fallback` when nothing remains.
 */
export function sanitizeFilename(input: string, fallback = 'video'): string {
  const raw = typeof input === 'string' ? input : '';
  const lastSegment = raw.split(/[\\/]/).pop() ?? '';
  const replaced = lastSegment.replace(ALLOWED_FILENAME_CHARS, '_');
  const withoutLeadingDots = replaced.replace(/^\.+/, '');
  // Cap before stripping trailing separators so truncation cannot leave a
  // trailing "." that storage keys reject.
  const capped = withoutLeadingDots.slice(0, MAX_FILENAME_LENGTH);
  const cleaned = capped.replace(/[. ]+$/g, '');
  if (cleaned.length === 0 || /^[._-]+$/.test(cleaned)) {
    return fallback;
  }
  return cleaned;
}

function assertIdPart(id: string, label: string): void {
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) {
    throw new ValidationError(
      `${label} must contain only lowercase letters, digits, "_" or "-"`,
    );
  }
}

export function buildSourceKey(id: string, filename: string): string {
  assertIdPart(id, 'video source id');
  return `sources/${id}/${sanitizeFilename(filename)}`;
}

export function buildClipKey(clipId: string): string {
  assertIdPart(clipId, 'clip id');
  return `clips/${clipId}/vertical-9x16.mp4`;
}

/**
 * Reject anything that could escape the storage root or collide with internal
 * staging state.
 */
export function assertStorageKey(key: string): string {
  if (typeof key !== 'string' || key.length === 0) {
    throw new StorageError('Storage key must be a non-empty string');
  }
  if (/\p{Cc}/u.test(key)) {
    throw new StorageError('Storage key must not contain control characters');
  }
  if (key.includes('\\')) {
    throw new StorageError(`Storage key must not contain backslashes: "${key}"`);
  }
  if (key.startsWith('/') || /^[A-Za-z]:/.test(key)) {
    throw new StorageError(`Storage key must be relative: "${key}"`);
  }

  const segments = key.split('/');
  for (const segment of segments) {
    if (segment.length === 0 || segment === '.' || segment === '..') {
      throw new StorageError(`Storage key contains an invalid path segment: "${key}"`);
    }
    if (segment.endsWith('.') || segment.endsWith(' ')) {
      throw new StorageError(
        `Storage key segment must not end with "." or a space: "${key}"`,
      );
    }
  }

  if (segments[0]?.toLowerCase() === '.staging') {
    throw new StorageError(`Storage key must not use the reserved staging prefix: "${key}"`);
  }

  return key;
}
