/** Error code of an attempt whose unknown outcome a person has decided to ignore. */
export const DISMISSED = 'dismissed';

/** The smallest UUIDv7 of this moment. Turns a time range into a range of ids. */
export function firstIdAt(time: Date): string {
  const hex = Math.max(0, time.getTime()).toString(16).padStart(12, '0');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-7000-8000-000000000000`;
}

/** Redis sorted set with the last sign of life of every worker, in milliseconds. */
export const WORKERS_KEY = 'postrota:workers';
export const WORKER_TIMEOUT_MS = 30_000;
