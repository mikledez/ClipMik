import { describe, expect, it, vi } from 'vitest';

import { createLogger } from '@clipmik/core';

import { createReconciler, type ReconcileRepository } from '../src/reconcile';

const logger = createLogger({ level: 'error', sink: () => undefined });
const config = { reconcileGraceMs: 30_000, reconcileBatchSize: 100 };

function createFakeRepository() {
  return {
    findStaleSources: vi.fn().mockResolvedValue([]),
    findStaleClips: vi.fn().mockResolvedValue([]),
    markSourceFailed: vi.fn().mockResolvedValue(1),
    failStaleClip: vi.fn().mockResolvedValue(1),
  };
}

function asRepository(repository: ReturnType<typeof createFakeRepository>): ReconcileRepository {
  return repository as unknown as ReconcileRepository;
}

function sourceRow(id: string) {
  return { id, updatedAt: new Date(), status: 'PROCESSING' as const };
}

function clipRow(
  id: string,
  queueJobId: string | null,
  status: 'QUEUED' | 'RUNNING' = 'QUEUED',
) {
  return { id, queueJobId, updatedAt: new Date(), status };
}

function jobInState(state: string) {
  return { getState: vi.fn().mockResolvedValue(state) };
}

describe('createReconciler', () => {
  it('marks a source FAILED when its queue job is missing', async () => {
    const repository = createFakeRepository();
    repository.findStaleSources.mockResolvedValue([sourceRow('vs_1')]);
    const queue = { getJob: vi.fn().mockResolvedValue(null) };
    const now = Date.UTC(2026, 0, 1);
    const reconciler = createReconciler({ repository: asRepository(repository), queue, config, logger });

    const summary = await reconciler.reconcileOnce(now);

    expect(repository.findStaleSources).toHaveBeenCalledWith(
      new Date(now - config.reconcileGraceMs),
      config.reconcileBatchSize,
    );
    expect(repository.markSourceFailed).toHaveBeenCalledWith(
      'vs_1',
      'Probe job was lost; upload again',
    );
    expect(summary).toMatchObject({
      checkedSources: 1,
      failedSources: 1,
      checkedClips: 0,
      failedClips: 0,
      skipped: false,
    });
  });

  it('leaves sources with active or delayed jobs untouched', async () => {
    const repository = createFakeRepository();
    repository.findStaleSources.mockResolvedValue([sourceRow('vs_1'), sourceRow('vs_2')]);
    const queue = {
      getJob: vi
        .fn()
        .mockResolvedValueOnce({ getState: async () => 'active' })
        .mockResolvedValueOnce({ getState: async () => 'delayed' }),
    };
    const reconciler = createReconciler({ repository: asRepository(repository), queue, config, logger });

    const summary = await reconciler.reconcileOnce();

    expect(repository.markSourceFailed).not.toHaveBeenCalled();
    expect(summary.checkedSources).toBe(2);
    expect(summary.failedSources).toBe(0);
  });

  it('marks a source FAILED when its queue job failed', async () => {
    const repository = createFakeRepository();
    repository.findStaleSources.mockResolvedValue([sourceRow('vs_1')]);
    const queue = { getJob: vi.fn().mockResolvedValue({ getState: async () => 'failed' }) };
    const reconciler = createReconciler({ repository: asRepository(repository), queue, config, logger });

    const summary = await reconciler.reconcileOnce();

    expect(repository.markSourceFailed).toHaveBeenCalledWith(
      'vs_1',
      'Probe job failed; upload again',
    );
    expect(summary.failedSources).toBe(1);
  });

  it('marks a completed job without a result as FAILED', async () => {
    const repository = createFakeRepository();
    repository.findStaleClips.mockResolvedValue([clipRow('clip_1', 'clip_1')]);
    const queue = { getJob: vi.fn().mockResolvedValue({ getState: async () => 'completed' }) };
    const reconciler = createReconciler({ repository: asRepository(repository), queue, config, logger });

    const summary = await reconciler.reconcileOnce();

    expect(repository.failStaleClip).toHaveBeenCalledWith(
      'clip_1',
      'QUEUED',
      'Render job finished without a result',
    );
    expect(summary.failedClips).toBe(1);
  });

  it('marks a clip FAILED when its queue job is missing and fails null job ids', async () => {
    const repository = createFakeRepository();
    repository.findStaleClips.mockResolvedValue([
      clipRow('clip_1', 'clip_1'),
      clipRow('clip_2', null),
    ]);
    const queue = { getJob: vi.fn().mockResolvedValue(undefined) };
    const reconciler = createReconciler({ repository: asRepository(repository), queue, config, logger });

    const summary = await reconciler.reconcileOnce();

    expect(queue.getJob).toHaveBeenCalledTimes(1);
    expect(repository.failStaleClip).toHaveBeenCalledWith(
      'clip_1',
      'QUEUED',
      'Render job was lost; create a new clip',
    );
    expect(repository.failStaleClip).toHaveBeenCalledWith(
      'clip_2',
      'QUEUED',
      'Render job was never queued; create a new clip',
    );
    expect(summary.checkedClips).toBe(2);
    expect(summary.failedClips).toBe(2);
  });

  it('leaves a RUNNING clip alone while its job is active or delayed', async () => {
    const repository = createFakeRepository();
    repository.findStaleClips.mockResolvedValue([
      clipRow('clip_1', 'clip_1', 'RUNNING'),
      clipRow('clip_2', 'clip_2', 'RUNNING'),
    ]);
    const queue = {
      getJob: vi
        .fn()
        .mockResolvedValueOnce(jobInState('active'))
        .mockResolvedValueOnce(jobInState('delayed')),
    };
    const reconciler = createReconciler({ repository: asRepository(repository), queue, config, logger });

    const summary = await reconciler.reconcileOnce();

    expect(repository.failStaleClip).not.toHaveBeenCalled();
    expect(summary).toMatchObject({ checkedClips: 2, failedClips: 0 });
  });

  it('fails a RUNNING clip whose job failed or vanished, guarded by RUNNING', async () => {
    const repository = createFakeRepository();
    repository.findStaleClips.mockResolvedValue([
      clipRow('clip_1', 'clip_1', 'RUNNING'),
      clipRow('clip_2', 'clip_2', 'RUNNING'),
    ]);
    const queue = {
      getJob: vi.fn().mockResolvedValueOnce(jobInState('failed')).mockResolvedValueOnce(null),
    };
    const reconciler = createReconciler({ repository: asRepository(repository), queue, config, logger });

    const summary = await reconciler.reconcileOnce();

    expect(repository.failStaleClip).toHaveBeenCalledWith(
      'clip_1',
      'RUNNING',
      'Render job failed; create a new clip',
    );
    expect(repository.failStaleClip).toHaveBeenCalledWith(
      'clip_2',
      'RUNNING',
      'Render job was lost; create a new clip',
    );
    expect(summary.failedClips).toBe(2);
  });

  it('skips a row when the queue lookup fails without zeroing the counts', async () => {
    const repository = createFakeRepository();
    repository.findStaleSources.mockResolvedValue([sourceRow('vs_1'), sourceRow('vs_2')]);
    const queue = {
      getJob: vi
        .fn()
        .mockRejectedValueOnce(new Error('redis down'))
        .mockResolvedValueOnce(null),
    };
    const reconciler = createReconciler({
      repository: asRepository(repository),
      queue,
      config,
      logger,
    });

    const summary = await reconciler.reconcileOnce();

    expect(summary).toMatchObject({
      checkedSources: 2,
      failedSources: 1,
      skipped: false,
    });
    expect(repository.markSourceFailed).toHaveBeenCalledTimes(1);
    expect(repository.markSourceFailed).toHaveBeenCalledWith(
      'vs_2',
      'Probe job was lost; upload again',
    );
  });

  it('returns a database_unavailable summary when a stale query fails', async () => {
    const repository = createFakeRepository();
    repository.findStaleSources.mockRejectedValue(new Error('db down'));
    const queue = { getJob: vi.fn() };
    const reconciler = createReconciler({
      repository: asRepository(repository),
      queue,
      config,
      logger,
    });

    const summary = await reconciler.reconcileOnce();

    expect(summary).toEqual({
      checkedSources: 0,
      checkedClips: 0,
      failedSources: 0,
      failedClips: 0,
      skipped: true,
      reason: 'database_unavailable',
    });
    expect(queue.getJob).not.toHaveBeenCalled();
    expect(repository.markSourceFailed).not.toHaveBeenCalled();
  });

  it('continues the batch when one row update fails', async () => {
    const repository = createFakeRepository();
    repository.findStaleSources.mockResolvedValue([sourceRow('vs_1'), sourceRow('vs_2')]);
    repository.markSourceFailed
      .mockRejectedValueOnce(new Error('update failed'))
      .mockResolvedValueOnce(1);
    const queue = { getJob: vi.fn().mockResolvedValue(null) };
    const reconciler = createReconciler({ repository: asRepository(repository), queue, config, logger });

    const summary = await reconciler.reconcileOnce();

    expect(summary.checkedSources).toBe(2);
    expect(summary.failedSources).toBe(1);
    expect(repository.markSourceFailed).toHaveBeenCalledTimes(2);
  });
});
