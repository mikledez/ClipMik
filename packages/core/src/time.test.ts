import { describe, expect, it } from 'vitest';
import { ValidationError } from './errors';
import { formatTimestamp, formatTimestampCompact, parseTimestamp } from './time';

describe('parseTimestamp', () => {
  it('parses seconds', () => {
    expect(parseTimestamp('5')).toBe(5_000);
    expect(parseTimestamp('0')).toBe(0);
  });

  it('parses fractional seconds', () => {
    expect(parseTimestamp('1.5')).toBe(1_500);
    expect(parseTimestamp('0.001')).toBe(1);
    expect(parseTimestamp('5.0005')).toBe(5_001);
  });

  it('parses MM:SS', () => {
    expect(parseTimestamp('01:05')).toBe(65_000);
    expect(parseTimestamp('90:00')).toBe(90 * 60_000);
    expect(parseTimestamp('01:02.25')).toBe(62_250);
  });

  it('parses HH:MM:SS with optional decimals', () => {
    expect(parseTimestamp('1:02:03')).toBe(3_723_000);
    expect(parseTimestamp('01:02:03.250')).toBe(3_723_250);
    expect(parseTimestamp('00:00:00.001')).toBe(1);
  });

  it('trims surrounding whitespace', () => {
    expect(parseTimestamp(' 00:10 ')).toBe(10_000);
  });

  it.each(['', '   ', 'abc', 'NaN', '-1', '1:-2', '1:2:3:4', '1::2', '01:60', '1:60:00', '1.2.3', ':10', '10:'])(
    'rejects malformed input %j',
    (input) => {
      expect(() => parseTimestamp(input)).toThrow(ValidationError);
    },
  );
});

describe('formatTimestamp', () => {
  it('formats HH:MM:SS.mmm', () => {
    expect(formatTimestamp(0)).toBe('00:00:00.000');
    expect(formatTimestamp(3_723_250)).toBe('01:02:03.250');
    expect(formatTimestamp(1)).toBe('00:00:00.001');
  });

  it('rejects invalid values', () => {
    expect(() => formatTimestamp(-1)).toThrow(ValidationError);
    expect(() => formatTimestamp(Number.NaN)).toThrow(ValidationError);
  });
});

describe('formatTimestampCompact', () => {
  it('uses MM:SS below an hour and H:MM:SS above it', () => {
    expect(formatTimestampCompact(65_000)).toBe('01:05');
    expect(formatTimestampCompact(3_723_000)).toBe('1:02:03');
  });
});
