'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import type { ApiErrorBody } from './api-types';

export class ApiRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly fields: Record<string, string> = {},
  ) {
    super(message);
  }
}

async function parse<T>(response: Response): Promise<T> {
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = (body as ApiErrorBody | null)?.error;
    throw new ApiRequestError(
      error?.message ?? `Request failed (${response.status})`,
      response.status,
      error?.fields,
    );
  }
  return body as T;
}

export async function apiGet<T>(path: string): Promise<T> {
  return parse<T>(await fetch(path, { cache: 'no-store' }));
}

export async function apiPost<T>(path: string, body: unknown): Promise<T> {
  return parse<T>(
    await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );
}

/**
 * Fetch `path`, and re-fetch every `intervalMs` while `shouldPoll(data)` is
 * true. Returns the latest data, the last error, and a manual reload.
 */
export function usePolled<T>(
  path: string,
  shouldPoll: (data: T) => boolean,
  intervalMs = 2000,
): { data: T | undefined; error: string | undefined; reload: () => void } {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string>();
  const [tick, setTick] = useState(0);
  const shouldPollRef = useRef(shouldPoll);
  shouldPollRef.current = shouldPoll;

  const reload = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async (): Promise<void> => {
      try {
        const next = await apiGet<T>(path);
        if (cancelled) return;
        setData(next);
        setError(undefined);
        if (shouldPollRef.current(next)) {
          timer = setTimeout(() => void load(), intervalMs);
        }
      } catch (caught) {
        if (cancelled) return;
        setError(caught instanceof Error ? caught.message : String(caught));
        timer = setTimeout(() => void load(), intervalMs * 2);
      }
    };
    void load();
    return () => {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [path, intervalMs, tick]);

  return { data, error, reload };
}

export function formatBytes(value: string | number | null): string {
  if (value === null) return '—';
  const bytes = Number(value);
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let size = bytes;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${size.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`;
}
