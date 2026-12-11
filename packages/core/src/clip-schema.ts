import { z } from 'zod';
import { createClipRequestSchema, type PresetId } from './contracts';
import { ValidationError } from './errors';
import { parseTimestamp } from './time';

export interface CreateClipSchemaConfig {
  minClipDurationMs: number;
  maxClipDurationSeconds: number;
}

export interface CreateClipInput {
  videoSourceId: string;
  title: string;
  start: string;
  end: string;
  preset: PresetId;
  /** Derived from `start`, integer milliseconds. */
  startMs: number;
  /** Derived from `end`, integer milliseconds. */
  endMs: number;
  /** Derived: `endMs - startMs`. */
  durationMs: number;
}

interface ParsedTimestamp {
  raw: string;
  ms: number;
}

/**
 * Parse a timestamp exactly once. A parse failure becomes a field-level issue,
 * so the API can report it against `start` or `end`.
 */
function timestampField(requiredMessage: string) {
  return z
    .string()
    .min(1, requiredMessage)
    .transform((input, ctx): ParsedTimestamp => {
      try {
        return { raw: input, ms: parseTimestamp(input) };
      } catch (error) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: error instanceof Error ? error.message : 'Invalid timestamp',
        });
        return z.NEVER;
      }
    });
}

/**
 * Build the API-facing create-clip schema. Timestamps are parsed to
 * milliseconds, ordering is enforced, and the clip duration is bounded by the
 * supplied configuration. Every failure is attached to a field path so the API
 * can return useful per-field validation errors.
 */
export function buildCreateClipSchema(config: CreateClipSchemaConfig) {
  if (!Number.isFinite(config.minClipDurationMs) || config.minClipDurationMs < 0) {
    throw new ValidationError('minClipDurationMs must be a non-negative number');
  }
  if (!Number.isFinite(config.maxClipDurationSeconds) || config.maxClipDurationSeconds <= 0) {
    throw new ValidationError('maxClipDurationSeconds must be a positive number');
  }

  const maxClipDurationMs = Math.round(config.maxClipDurationSeconds * 1000);

  return createClipRequestSchema
    .extend({
      start: timestampField('start is required'),
      end: timestampField('end is required'),
    })
    .superRefine((value, ctx) => {
      if (value.end.ms <= value.start.ms) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['end'],
          message: 'end must be greater than start',
        });
        return;
      }

      const durationMs = value.end.ms - value.start.ms;
      if (durationMs < config.minClipDurationMs) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['end'],
          message: `Clip must be at least ${config.minClipDurationMs} ms long`,
        });
      }
      if (durationMs > maxClipDurationMs) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['end'],
          message: `Clip must be at most ${config.maxClipDurationSeconds} seconds long`,
        });
      }
    })
    .transform(
      (value): CreateClipInput => ({
        videoSourceId: value.videoSourceId,
        title: value.title,
        start: value.start.raw,
        end: value.end.raw,
        preset: value.preset,
        startMs: value.start.ms,
        endMs: value.end.ms,
        durationMs: value.end.ms - value.start.ms,
      }),
    );
}

export type CreateClipSchema = ReturnType<typeof buildCreateClipSchema>;
