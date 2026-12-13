import * as fsp from 'node:fs/promises';
import { extname, isAbsolute, join, relative, sep } from 'node:path';

import { ValidationError } from '../errors';

/** Recognised recording containers when the caller does not pass `extensions`. */
export const DEFAULT_IMPORT_EXTENSIONS = [
  'mp4',
  'mov',
  'm4v',
  'mkv',
  'webm',
  'ts',
  'flv',
] as const;

export interface ImportCandidate {
  path: string;
  name: string;
  sizeBytes: number;
  modifiedAt: Date;
  /** Realpath of the allowed root this candidate was found under. */
  root: string;
}

export interface ListImportCandidatesOptions {
  /** Maximum directory levels below each root to walk. Defaults to 3. */
  maxDepth?: number;
  /** Maximum number of candidates returned. Defaults to 500. */
  maxEntries?: number;
  /** Lowercase extensions without a dot. Defaults to `DEFAULT_IMPORT_EXTENSIONS`. */
  extensions?: readonly string[];
}

function isStrictlyInside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel.length > 0 && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

async function realpathIfExists(path: string): Promise<string | undefined> {
  try {
    return await fsp.realpath(path);
  } catch {
    return undefined;
  }
}

/**
 * Validate a user-supplied import path against the allowed roots.
 *
 * The input is resolved with `realpath` first, so symlinks can never escape a
 * root. Returns the real path and its size; rejects with `ValidationError` when
 * the path is invalid, missing, outside every root, not a regular file, or
 * empty.
 */
export async function resolveImportPath(
  input: string,
  roots: readonly string[],
): Promise<{ path: string; sizeBytes: number }> {
  if (typeof input !== 'string' || input.trim().length === 0) {
    throw new ValidationError('Path must be a non-empty string');
  }
  if (input.includes('\0')) {
    throw new ValidationError('Path must not contain NUL bytes');
  }
  if (!isAbsolute(input)) {
    throw new ValidationError('Path must be absolute');
  }

  let real: string;
  try {
    real = await fsp.realpath(input);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new ValidationError('File not found', { cause: error });
    }
    throw new ValidationError('Failed to resolve path', { cause: error });
  }

  let allowed = false;
  for (const root of roots) {
    if (typeof root !== 'string' || root.length === 0) {
      continue;
    }
    const realRoot = await realpathIfExists(root);
    if (realRoot !== undefined && isStrictlyInside(realRoot, real)) {
      allowed = true;
      break;
    }
  }
  if (!allowed) {
    throw new ValidationError('Path is outside the allowed import directories');
  }

  let info;
  try {
    info = await fsp.stat(real);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new ValidationError('File not found', { cause: error });
    }
    throw new ValidationError('Failed to inspect path', { cause: error });
  }
  if (!info.isFile()) {
    throw new ValidationError('Path is not a regular file');
  }
  if (info.size <= 0) {
    throw new ValidationError('File is empty');
  }

  return { path: real, sizeBytes: info.size };
}

/**
 * List importable files under the allowed roots.
 *
 * Skips dot-entries and symlinks, walks at most `maxDepth` directory levels
 * below each root, and returns regular files whose extension is allowed,
 * newest first. Missing roots are ignored.
 */
export async function listImportCandidates(
  roots: readonly string[],
  options: ListImportCandidatesOptions = {},
): Promise<ImportCandidate[]> {
  const maxDepth = options.maxDepth ?? 3;
  const maxEntries = options.maxEntries ?? 500;
  const extensions = new Set(
    (options.extensions ?? DEFAULT_IMPORT_EXTENSIONS).map((ext) =>
      ext.toLowerCase().replace(/^\./, ''),
    ),
  );

  const results: ImportCandidate[] = [];
  const seenRoots = new Set<string>();

  const walk = async (dir: string, root: string, depth: number): Promise<void> => {
    if (depth > maxDepth) {
      return;
    }
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.isSymbolicLink()) {
        continue;
      }
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath, root, depth + 1);
        continue;
      }
      if (!entry.isFile()) {
        continue;
      }
      const extension = extname(entry.name).slice(1).toLowerCase();
      if (!extensions.has(extension)) {
        continue;
      }
      let info;
      try {
        info = await fsp.stat(fullPath);
      } catch {
        continue;
      }
      if (!info.isFile()) {
        continue;
      }
      results.push({
        path: fullPath,
        name: entry.name,
        sizeBytes: info.size,
        modifiedAt: info.mtime,
        root,
      });
    }
  };

  for (const root of roots) {
    if (typeof root !== 'string' || root.length === 0) {
      continue;
    }
    const realRoot = await realpathIfExists(root);
    if (realRoot === undefined || seenRoots.has(realRoot)) {
      continue;
    }
    seenRoots.add(realRoot);
    await walk(realRoot, realRoot, 0);
  }

  results.sort((a, b) => b.modifiedAt.getTime() - a.modifiedAt.getTime());
  return results.slice(0, maxEntries);
}
