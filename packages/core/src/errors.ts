/**
 * Framework-free error types shared by the API, worker, and core libraries.
 *
 * `code` is a stable machine-readable identifier; `status` is the HTTP status
 * the API layer should map the error to when it crosses a request boundary.
 */
export class AppError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status = 500, options?: { cause?: unknown }) {
    super(message, options);
    this.name = new.target.name;
    this.code = code;
    this.status = status;
  }
}

export class ValidationError extends AppError {
  constructor(message: string, options?: { cause?: unknown }) {
    super('VALIDATION_ERROR', message, 400, options);
  }
}

export class StorageError extends AppError {
  constructor(message: string, options?: { cause?: unknown }) {
    super('STORAGE_ERROR', message, 500, options);
  }
}

export class MediaError extends AppError {
  constructor(
    message: string,
    options?: { cause?: unknown },
    code: string = 'MEDIA_ERROR',
  ) {
    super(code, message, 422, options);
  }
}

/**
 * A media failure that retrying cannot fix (corrupt input, unsupported codec,
 * invalid stream layout). BullMQ jobs should not be retried after this error.
 */
export class NonRetryableMediaError extends MediaError {
  readonly retryable = false;

  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options, 'NON_RETRYABLE_MEDIA_ERROR');
  }
}
