import { z } from 'zod';

/**
 * Client-safe contracts for ClipMik.
 *
 * This module (and everything it imports) must never touch the filesystem,
 * child processes, or other Node-only APIs. It is safe to import from the
 * Next.js client bundle via `@clipmik/core/contracts`.
 */

export const VIDEO_SOURCE_STATUSES = ['PROCESSING', 'READY', 'FAILED'] as const;
export type VideoSourceStatus = (typeof VIDEO_SOURCE_STATUSES)[number];

export const CLIP_STATUSES = ['QUEUED', 'RUNNING', 'COMPLETED', 'FAILED'] as const;
export type ClipStatus = (typeof CLIP_STATUSES)[number];

export const PRESET_IDS = ['vertical-9x16'] as const;
export type PresetId = (typeof PRESET_IDS)[number];

export const clipPresetSchema = z.object({
  id: z.enum(PRESET_IDS),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  label: z.string().min(1),
});
export type ClipPreset = z.infer<typeof clipPresetSchema>;

/**
 * Shape accepted by POST /api/clips. Timestamp strings are validated and
 * converted to milliseconds by `buildCreateClipSchema` in `clip-schema.ts`.
 */
export const createClipRequestSchema = z.object({
  videoSourceId: z.string().trim().min(1, 'videoSourceId is required'),
  title: z.string().trim().min(1, 'title is required').max(120, 'title must be at most 120 characters'),
  start: z.string().min(1, 'start is required'),
  end: z.string().min(1, 'end is required'),
  preset: z.enum(PRESET_IDS),
});
export type CreateClipRequest = z.infer<typeof createClipRequestSchema>;

/**
 * Query metadata accepted by the upload endpoint. The filename is sanitized
 * separately (`sanitizeFilename` in `storage/keys.ts`) before it is used on
 * disk; this schema only guarantees that a non-empty value was supplied.
 */
export const uploadMetadataSchema = z.object({
  filename: z.string().trim().min(1, 'filename is required'),
});
export type UploadMetadata = z.infer<typeof uploadMetadataSchema>;
