export interface AbortRegistry {
  /** Create (or replace) the controller for a job and return its signal. */
  register(id: string): AbortSignal;
  /** Forget a finished job's controller. */
  release(id: string): void;
  /** Abort every active job. Safe to call repeatedly and never throws. */
  abortAll(reason?: unknown): void;
}

/**
 * Tracks AbortControllers for in-flight jobs so shutdown can cancel child
 * processes without reaching into BullMQ internals.
 */
export function createAbortRegistry(): AbortRegistry {
  const controllers = new Map<string, AbortController>();

  return {
    register(id) {
      // A duplicate id means the previous job was abandoned; abort it so its
      // child process cannot outlive the slot.
      controllers.get(id)?.abort(new Error('Job was superseded'));
      const controller = new AbortController();
      controllers.set(id, controller);
      return controller.signal;
    },

    release(id) {
      controllers.delete(id);
    },

    abortAll(reason) {
      for (const controller of controllers.values()) {
        try {
          controller.abort(reason);
        } catch {
          // Aborting must never prevent the remaining jobs from being aborted.
        }
      }
      controllers.clear();
    },
  };
}
