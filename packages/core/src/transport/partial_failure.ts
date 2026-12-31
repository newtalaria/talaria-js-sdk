
/**
 * Per-item refusals inside an HTTP 200 ingest response.
 *
 * The server answers 200 with acceptedCount, failedCount and
 * failures: [{ index, message }] when it took some items of a batch and
 * refused others. `index` is the item's position in the array that was sent.
 *
 * Only temporary refusals are retried: the ingest queue is full, ingest is
 * overloaded, the per-minute ingest rate limit, a stopped worker, a full
 * spill, or storage that is missing or failed. Everything else (invalid
 * payload, quota, spending cap, paused or blocked workspace, size limits,
 * unknown text) is permanent and is dropped, as before.
 */

/** Refused items are sent again at most this many times, then dropped. */
export const MAX_PARTIAL_RETRIES = 5;

const TEMPORARY_PREFIXES = [
  'ingest queue is full',
  'ingest is overloaded',
  'ingest rate limit exceeded',
  'ingest worker is not running',
  'ingest spill is full',
  'ingest storage is not configured',
  'ingest storage write failed',
];

/** Inline processing (no queue) writes `DomainException.toString()`. */
const EXCEPTION_PREFIX =
  /^(?:ratelimitexceeded|serviceunavailable|quotaexceeded|validationfailure|conflict|notfound|unauthorized)\s*:\s*/;

export function isTemporaryRefusal(message: unknown): boolean {
  if (typeof message !== 'string') return false;
  let text = message.trim().toLowerCase();
  text = text.replace(EXCEPTION_PREFIX, '');
  return TEMPORARY_PREFIXES.some((prefix) => text.startsWith(prefix));
}

/**
 * Indexes of items refused for a temporary reason, or `null` when the body
 * is not a well-formed partial refusal (then the caller keeps today's
 * behaviour: a 2xx is a success).
 *
 * Well-formed means `failedCount` is a positive integer, `failures` is a
 * list of exactly `failedCount` entries, and every entry has an integer
 * `index` inside the batch and a string `message`.
 */
export function temporaryRefusedIndexes(
  body: unknown,
  batchSize: number,
): number[] | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const map = body as Record<string, unknown>;
  const failedCount = map.failedCount;
  if (typeof failedCount !== 'number' || !Number.isInteger(failedCount)) {
    return null;
  }
  if (failedCount <= 0) return null;
  const failures = map.failures;
  if (!Array.isArray(failures) || failures.length !== failedCount) return null;
  const retry: number[] = [];
  const seen = new Set<number>();
  for (const failure of failures) {
    if (!failure || typeof failure !== 'object') return null;
    const index = (failure as Record<string, unknown>).index;
    const message = (failure as Record<string, unknown>).message;
    if (
      typeof index !== 'number' ||
      !Number.isInteger(index) ||
      index < 0 ||
      index >= batchSize ||
      typeof message !== 'string'
    ) {
      return null;
    }
    if (seen.has(index)) return null;
    seen.add(index);
    if (isTemporaryRefusal(message)) retry.push(index);
  }
  retry.sort((a, b) => a - b);
  return retry;
}

const attempts = new WeakMap<object, number>();

/** Counts one retry of `item`; false when it already used all retries. */
export function takePartialRetry(item: object): boolean {
  const used = attempts.get(item) ?? 0;
  if (used >= MAX_PARTIAL_RETRIES) return false;
  attempts.set(item, used + 1);
  return true;
}
