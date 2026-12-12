import { probeJobId, type AppConfig, type Logger } from '@clipmik/core';

import { toErrorMessage } from './error-message';
import type { StaleClipRow, StaleSourceRow } from './repository';

export interface ReconcileJob {
  getState(): Promise<string>;
}

/** Minimal queue surface needed by the reconciler (keeps tests hermetic). */
export interface ReconcileQueue {
  getJob(jobId: string): Promise<ReconcileJob | null | undefined>;
}

export interface ReconcileRepository {
  findStaleSources(cutoff: Date, limit: number): Promise<StaleSourceRow[]>;
  findStaleClips(cutoff: Date, limit: number): Promise<StaleClipRow[]>;
  markSourceFailed(id: string, message: string): Promise<number>;
  failStaleClip(
    id: string,
    fromStatus: 'QUEUED' | 'RUNNING',
    message: string,
  ): Promise<number>;
}

export interface ReconcileDeps {
  repository: ReconcileRepository;
  queue: ReconcileQueue;
  config: Pick<AppConfig, 'reconcileGraceMs' | 'reconcileBatchSize'>;
  logger: Logger;
}

export interface ReconcileSummary {
  checkedSources: number;
  checkedClips: number;
  failedSources: number;
  failedClips: number;
  skipped: boolean;
  reason?: 'redis_unavailable' | 'database_unavailable';
}

const LOST_SOURCE_MESSAGE = 'Probe job was lost; upload again';
const LOST_CLIP_MESSAGE = 'Render job was lost; create a new clip';
const FAILED_SOURCE_MESSAGE = 'Probe job failed; upload again';
const FAILED_CLIP_MESSAGE = 'Render job failed; create a new clip';
const FINISHED_SOURCE_MESSAGE = 'Probe job finished without a result';
const FINISHED_CLIP_MESSAGE = 'Render job finished without a result';
const NEVER_QUEUED_CLIP_MESSAGE = 'Render job was never queued; create a new clip';

// `paused` is not in this BullMQ version's JobState type but can still be
// observed in Redis, so compare as strings.
const ALIVE_STATES = new Set([
  'waiting',
  'active',
  'delayed',
  'waiting-children',
  'prioritized',
  'paused',
]);

/**
 * Repair rows whose queue job disappeared or reached a terminal state without
 * updating the database.
 *
 * Failure isolation: the stale queries are guarded separately (a database
 * outage returns `skipped`), and each row's queue lookup/update is guarded so a
 * single bad row cannot abort the batch or zero the counts. An outage is
 * logged once per consecutive window and the flag resets after a healthy pass.
 */
export function createReconciler(deps: ReconcileDeps): {
  reconcileOnce: (now?: number) => Promise<ReconcileSummary>;
} {
  const { repository, queue, config, logger } = deps;

  let outageLogged = false;
  let healthy = true;

  function noteOutage(message: string, error: unknown): void {
    healthy = false;
    if (outageLogged) {
      return;
    }
    outageLogged = true;
    logger.warn(message, { error: toErrorMessage(error) });
  }

  function logRowFailure(message: string, id: string, error: unknown): void {
    healthy = false;
    logger.warn(message, { id, error: toErrorMessage(error) });
  }

  function skippedSummary(): ReconcileSummary {
    return {
      checkedSources: 0,
      checkedClips: 0,
      failedSources: 0,
      failedClips: 0,
      skipped: true,
      reason: 'database_unavailable',
    };
  }

  async function reconcileOnce(now: number = Date.now()): Promise<ReconcileSummary> {
    healthy = true;
    const summary: ReconcileSummary = {
      checkedSources: 0,
      checkedClips: 0,
      failedSources: 0,
      failedClips: 0,
      skipped: false,
    };

    const cutoff = new Date(now - config.reconcileGraceMs);
    const batch = config.reconcileBatchSize;

    let sources: StaleSourceRow[];
    try {
      sources = await repository.findStaleSources(cutoff, batch);
    } catch (error) {
      noteOutage('reconciliation skipped: stale source query failed', error);
      return skippedSummary();
    }

    let clips: StaleClipRow[];
    try {
      clips = await repository.findStaleClips(cutoff, batch);
    } catch (error) {
      noteOutage('reconciliation skipped: stale clip query failed', error);
      return skippedSummary();
    }

    for (const source of sources) {
      summary.checkedSources += 1;
      await reconcileSource(source, summary);
    }

    for (const clip of clips) {
      summary.checkedClips += 1;
      await reconcileClip(clip, summary);
    }

    if (healthy) {
      outageLogged = false;
    }
    return summary;
  }

  async function reconcileSource(
    source: StaleSourceRow,
    summary: ReconcileSummary,
  ): Promise<void> {
    const jobId = probeJobId(source.id);
    const outcome = await classifyJobSafely(jobId, 'source');
    if (outcome === 'alive' || outcome === 'unknown' || outcome === 'error') {
      return;
    }

    const message =
      outcome === 'lost'
        ? LOST_SOURCE_MESSAGE
        : outcome === 'failed'
          ? FAILED_SOURCE_MESSAGE
          : FINISHED_SOURCE_MESSAGE;
    try {
      const updated = await repository.markSourceFailed(source.id, message);
      if (updated > 0) {
        summary.failedSources += 1;
      }
    } catch (error) {
      logRowFailure('failed to mark stale source as failed', source.id, error);
    }
  }

  async function reconcileClip(clip: StaleClipRow, summary: ReconcileSummary): Promise<void> {
    if (clip.status !== 'QUEUED' && clip.status !== 'RUNNING') {
      return;
    }
    const fromStatus = clip.status;

    let message: string;
    if (clip.queueJobId === null) {
      // Nothing will ever pick this clip up (enqueue failed after the row was
      // created); fail it rather than leave it "queued" forever.
      message = NEVER_QUEUED_CLIP_MESSAGE;
    } else {
      // Decide by job state, not row age: a long render keeps its job
      // `active`, and a retry waiting on backoff is `delayed`.
      const outcome = await classifyJobSafely(clip.queueJobId, 'clip');
      if (outcome === 'alive' || outcome === 'unknown' || outcome === 'error') {
        return;
      }
      message =
        outcome === 'lost'
          ? LOST_CLIP_MESSAGE
          : outcome === 'failed'
            ? FAILED_CLIP_MESSAGE
            : FINISHED_CLIP_MESSAGE;
    }

    try {
      // Guarded by the status we read, so a clip a worker claimed in the
      // meantime is not clobbered.
      const updated = await repository.failStaleClip(clip.id, fromStatus, message);
      if (updated > 0) {
        summary.failedClips += 1;
      }
    } catch (error) {
      logRowFailure('failed to mark stale clip as failed', clip.id, error);
    }
  }

  async function classifyJobSafely(
    jobId: string,
    kind: 'source' | 'clip',
  ): Promise<'alive' | 'lost' | 'failed' | 'completed' | 'unknown' | 'error'> {
    try {
      const job = await queue.getJob(jobId);
      return await classifyJob(jobId, job, kind);
    } catch (error) {
      // A Redis outage or a single broken job must not abort the batch or zero
      // the counts for rows already processed.
      logRowFailure('reconciliation row skipped: queue lookup failed', jobId, error);
      return 'error';
    }
  }

  async function classifyJob(
    jobId: string,
    job: ReconcileJob | null | undefined,
    kind: 'source' | 'clip',
  ): Promise<'alive' | 'lost' | 'failed' | 'completed' | 'unknown'> {
    if (job === null || job === undefined) {
      return 'lost';
    }

    const state = String(await job.getState());
    if (ALIVE_STATES.has(state)) {
      return 'alive';
    }
    if (state === 'failed') {
      return 'failed';
    }
    if (state === 'completed') {
      return 'completed';
    }

    logger.warn('unknown queue state during reconciliation', { kind, jobId, state });
    return 'unknown';
  }

  return { reconcileOnce };
}