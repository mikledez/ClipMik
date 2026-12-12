import { describe, expect, it } from 'vitest';

import { QUEUE_NAME } from '@clipmik/core';

import { WORKER_QUEUE_NAME } from '../src/queue';

describe('worker queue wiring', () => {
  it('subscribes to the shared media queue', () => {
    expect(WORKER_QUEUE_NAME).toBe(QUEUE_NAME);
    expect(WORKER_QUEUE_NAME).toBe('media');
  });
});
