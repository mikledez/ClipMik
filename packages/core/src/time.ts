import { ValidationError } from './errors';

const MILLISECONDS_PER_SECOND = 1000;
const MILLISECONDS_PER_MINUTE = 60 * MILLISECONDS_PER_SECOND;
const MILLISECONDS_PER_HOUR = 60 * MILLISECONDS_PER_MINUTE;

const INTEGER_PART = /^\d+$/;
const DECIMAL_PART = /^\d+(?:\.\d+)?$/;

/**
 * Parse a human-friendly timestamp into integer milliseconds.
 *
 * Accepted formats:
 * - `SS`            e.g. `5`, `5.25`
 * - `MM:SS`         e.g. `01:05`, `90:00.5`
 * - `HH:MM:SS`      e.g. `1:02:03`, `01:02:03.250`
 *
 * The last component may contain decimals. Negative values, empty input,
 * malformed input, and out-of-range minute/second components are rejected.
 * There is intentionally no upper duration cap here; clip limits are enforced
 * by the clip schema.
 */
export function parseTimestamp(input: string): number {
  if (typeof input !== 'string') {
    throw new ValidationError('Timestamp must be a string');
  }

  const value = input.trim();
  if (value.length === 0) {
    throw new ValidationError('Timestamp must not be empty');
  }
  if (value.includes('-')) {
    throw new ValidationError(`Timestamp must not be negative: "${input}"`);
  }

  const parts = value.split(':');
  if (parts.length < 1 || parts.length > 3) {
    throw new ValidationError(`Invalid timestamp format: "${input}"`);
  }

  const numericParts: number[] = [];
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index];
    if (part === undefined || part.length === 0) {
      throw new ValidationError(`Invalid timestamp format: "${input}"`);
    }

    const isLast = index === parts.length - 1;
    const pattern = isLast ? DECIMAL_PART : INTEGER_PART;
    if (!pattern.test(part)) {
      throw new ValidationError(`Invalid timestamp format: "${input}"`);
    }

    const parsed = Number(part);
    if (!Number.isFinite(parsed)) {
      throw new ValidationError(`Invalid timestamp value: "${input}"`);
    }
    numericParts.push(parsed);
  }

  let hours = 0;
  let minutes = 0;
  let seconds = 0;

  if (numericParts.length === 1) {
    seconds = numericParts[0] ?? 0;
  } else if (numericParts.length === 2) {
    minutes = numericParts[0] ?? 0;
    seconds = numericParts[1] ?? 0;
  } else {
    hours = numericParts[0] ?? 0;
    minutes = numericParts[1] ?? 0;
    seconds = numericParts[2] ?? 0;
    if (minutes >= 60) {
      throw new ValidationError(`Minutes must be less than 60: "${input}"`);
    }
  }

  if (seconds >= 60) {
    throw new ValidationError(`Seconds must be less than 60: "${input}"`);
  }

  const totalMs = hours * MILLISECONDS_PER_HOUR + minutes * MILLISECONDS_PER_MINUTE + seconds * MILLISECONDS_PER_SECOND;
  const rounded = Math.round(totalMs);
  if (!Number.isFinite(rounded) || rounded < 0) {
    throw new ValidationError(`Invalid timestamp value: "${input}"`);
  }
  return rounded;
}

function pad(value: number, length = 2): string {
  return String(value).padStart(length, '0');
}

/**
 * Format milliseconds as `HH:MM:SS.mmm` for display. Hours are always shown.
 */
export function formatTimestamp(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) {
    throw new ValidationError('Timestamp must be a non-negative finite number');
  }

  const totalMs = Math.round(ms);
  const hours = Math.floor(totalMs / MILLISECONDS_PER_HOUR);
  const minutes = Math.floor((totalMs % MILLISECONDS_PER_HOUR) / MILLISECONDS_PER_MINUTE);
  const seconds = Math.floor((totalMs % MILLISECONDS_PER_MINUTE) / MILLISECONDS_PER_SECOND);
  const millis = totalMs % MILLISECONDS_PER_SECOND;

  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}.${pad(millis, 3)}`;
}

/**
 * Compact display format: `MM:SS` below one hour, `H:MM:SS` at or above it.
 */
export function formatTimestampCompact(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) {
    throw new ValidationError('Timestamp must be a non-negative finite number');
  }

  const totalSeconds = Math.floor(Math.round(ms) / MILLISECONDS_PER_SECOND);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (hours > 0) {
    return `${hours}:${pad(minutes)}:${pad(seconds)}`;
  }
  return `${pad(minutes)}:${pad(seconds)}`;
}
