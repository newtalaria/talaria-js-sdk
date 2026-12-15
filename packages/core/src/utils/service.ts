/**
 * OTel service.name / service.version for event and analytics ingest (K-1).
 * The server accepts ^[A-Za-z0-9][A-Za-z0-9._+@-]{0,127}$ and rejects the
 * event otherwise, so the SDK cleans the value instead of risking the event:
 * trimmed, other characters become "-", max 128. Empty means "not sent".
 */
export function normalizeServiceField(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = raw
    .trim()
    .replace(/[^A-Za-z0-9._+@-]+/g, '-')
    .replace(/^[^A-Za-z0-9]+/, '')
    .slice(0, 128);
  return cleaned || undefined;
}
