/**
 * JSON shapes returned by the ClipMik API. Client-safe: no Node imports.
 * BigInt sizes are serialised as decimal strings.
 */
import type { ClipStatus, VideoSourceStatus } from '@clipmik/core/contracts';

export interface SourceDto {
  id: string;
  title: string;
  originalFilename: string;
  mimeType: string | null;
  sizeBytes: string;
  durationMs: number | null;
  width: number | null;
  height: number | null;
  status: VideoSourceStatus;
  error: string | null;
  /** Whether a browser can usually play the container directly. */
  browserPlayable: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ClipDto {
  id: string;
  videoSourceId: string;
  title: string;
  startMs: number;
  endMs: number;
  preset: string;
  status: ClipStatus;
  progress: number;
  attempts: number;
  outputSizeBytes: string | null;
  outputDurationMs: number | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface ImportCandidateDto {
  path: string;
  name: string;
  sizeBytes: number;
  modifiedAt: string;
}

export interface ApiErrorBody {
  error: { code: string; message: string; fields?: Record<string, string> };
}
