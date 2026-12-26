/** The API answered with an error. `code` is stable, `message` is for people. */
export class EmailApiError extends Error {
  override readonly name = 'EmailApiError';

  constructor(
    message: string,
    readonly code: string,
    readonly status: number,
    readonly details: unknown,
    readonly requestId: string | null,
    readonly retryAfterSeconds: number | null,
  ) {
    super(message);
  }
}

/**
 * The API could not be reached, or did not answer in time. The email may have been accepted:
 * repeat the call with the same idempotency key to find out.
 */
export class EmailConnectionError extends Error {
  override readonly name = 'EmailConnectionError';
}
