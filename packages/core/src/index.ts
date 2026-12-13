/**
 * Server-safe barrel for `@clipmik/core`.
 *
 * This entry point may pull in Node-only modules (fs, child_process). Client
 * code must import the client-safe contracts instead:
 *
 *   import { ... } from '@clipmik/core/contracts';
 */

export * from './contracts';
export * from './errors';
export * from './time';
export * from './presets';
export * from './clip-schema';
export * from './job-contracts';
export {
  LOCAL_ONLY_STORAGE_MESSAGE,
  LOG_LEVELS,
  getConfig,
  parseConfig,
} from './config';
export type { AppConfig, LogLevel, ParsedEnv } from './config';
export * from './logger';
export * from './ffmpeg/args';
export * from './ffmpeg/ffprobe';
export * from './ffmpeg/progress';
export * from './storage/types';
export * from './storage/keys';
export * from './storage/local';
export * from './storage/import-path';
export * from './storage/factory';
export * from './storage/sweep';
export * from './upload/containers';
