import { MEDIA_QUEUE_NAME } from '@clipmik/queue';

export {
  createMediaQueue,
  createRedisOptions,
  enqueueProbe,
  enqueueRender,
  waitUntilReady,
  type MediaJobData,
  type MediaQueue,
} from '@clipmik/queue';

/**
 * The single queue every media worker subscribes to. Probe and render jobs
 * share it, so job names must be dispatched inside one Worker.
 */
export const WORKER_QUEUE_NAME = MEDIA_QUEUE_NAME;
