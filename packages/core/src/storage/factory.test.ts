import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LOCAL_ONLY_STORAGE_MESSAGE, parseConfig } from '../config';
import { ValidationError } from '../errors';
import { createReadyStorage, createStorage } from './factory';
import { LocalStorage } from './local';

describe('storage factory', () => {
  const dirs: string[] = [];

  afterEach(async () => {
    await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  it('creates local storage', () => {
    const config = parseConfig({});
    expect(createStorage(config)).toBeInstanceOf(LocalStorage);
  });

  it('ensures local storage directories exist', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'clipmik-factory-'));
    dirs.push(baseDir);
    const config = { ...parseConfig({}), localStorageDir: join(baseDir, 'storage') };

    const storage = await createReadyStorage(config);
    expect(await stat(join(baseDir, 'storage'))).toBeTruthy();
    expect(await stat(join(baseDir, 'storage', '.staging'))).toBeTruthy();
    expect(storage).toBeInstanceOf(LocalStorage);
  });

  it('rejects non-local drivers with the M1 message', () => {
    const config = { ...parseConfig({}), storageDriver: 's3' as unknown as 'local' };
    expect(() => createStorage(config)).toThrow(
      /not implemented in M1; only local storage is supported/,
    );
    expect(() => createStorage(config)).toThrow(LOCAL_ONLY_STORAGE_MESSAGE('s3'));
    expect(() => createStorage(config)).toThrow(ValidationError);
  });
});
