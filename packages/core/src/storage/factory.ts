import type { AppConfig } from '../config';
import { getConfig, LOCAL_ONLY_STORAGE_MESSAGE } from '../config';
import { ValidationError } from '../errors';
import type { Logger } from '../logger';
import { LocalStorage } from './local';
import type { Storage } from './types';

/**
 * Create the configured storage driver. M1 supports local disk only; any other
 * driver fails with a clear message instead of silently degrading.
 */
export function createStorage(config: AppConfig = getConfig(), logger?: Logger): Storage {
  if (config.storageDriver !== 'local') {
    throw new ValidationError(LOCAL_ONLY_STORAGE_MESSAGE(config.storageDriver));
  }
  return new LocalStorage({ baseDir: config.localStorageDir, logger });
}

/** Create storage and ensure its directories exist before returning. */
export async function createReadyStorage(
  config: AppConfig = getConfig(),
  logger?: Logger,
): Promise<Storage> {
  const storage = createStorage(config, logger);
  await storage.ensureReady();
  return storage;
}
