/**
 * Default key-name scrubber (C30). Values under sensitive keys in tags, extra
 * and breadcrumb data become `[Filtered]` before an event leaves the process.
 * Always on; add your own keys with the `scrubFields` init option, or change
 * events further with `beforeSend`.
 */
export const FILTERED = '[Filtered]';

const SENSITIVE_SUFFIXES = [
  'password',
  'passwd',
  'pwd',
  'secret',
  'token',
  'apikey',
  'authorization',
  'auth',
  'cookie',
  'creditcard',
  'cardnumber',
  'cvv',
  'cvc',
  'ssn',
  'privatekey',
];

let extraSuffixes: string[] = [];

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * Adds key names to the default list (init's `scrubFields`). Matched like the
 * defaults: case and separators ignored, and a key that ends with the name
 * matches. Replaces the previous extra list; the defaults always stay on.
 */
export function setScrubFields(fields?: readonly string[] | null): void {
  extraSuffixes = Array.isArray(fields)
    ? fields.filter((f): f is string => typeof f === 'string').map(normalizeKey).filter(Boolean)
    : [];
}

/** True when a key names a credential or card field (case and separators ignored). */
export function isSensitiveKey(key: string): boolean {
  const normalized = normalizeKey(key);
  if (!normalized) return false;
  return (
    SENSITIVE_SUFFIXES.some((suffix) => normalized.endsWith(suffix)) ||
    extraSuffixes.some((suffix) => normalized.endsWith(suffix))
  );
}

/** Returns a copy with sensitive keys filtered, or the input when nothing matched. */
export function scrubValue<T>(value: T, depth = 0): T {
  if (depth > 8 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    let changed = false;
    const out = value.map((item) => {
      const next = scrubValue(item, depth + 1);
      if (next !== item) changed = true;
      return next;
    });
    return (changed ? out : value) as T;
  }
  let changed = false;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (isSensitiveKey(key) && item !== null && item !== undefined && item !== '') {
      out[key] = FILTERED;
      changed = true;
      continue;
    }
    const next = scrubValue(item, depth + 1);
    if (next !== item) changed = true;
    out[key] = next;
  }
  return (changed ? out : value) as T;
}

/** Scrubs a JSON object string; returns the input when it is not JSON or nothing matched. */
export function scrubJson(json: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return json;
  }
  const scrubbed = scrubValue(parsed);
  return scrubbed === parsed ? json : JSON.stringify(scrubbed);
}
