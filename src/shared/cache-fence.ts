export const CACHE_CLEARED_EVENT = 'x-role:cache-cleared';

// A pending storage write can finish after Clear bios. Every reader must apply
// the independent clear marker, even if no content tab can repair the raw lane.
export function cacheClearTime(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

export function observationsAfterClear(input: unknown, clearedAt: number): unknown[] {
  if (!Array.isArray(input)) return [];
  return input.filter(item => item && typeof item === 'object' &&
    typeof (item as { observedAt?: unknown }).observedAt === 'number' && (item as { observedAt: number }).observedAt > clearedAt)
    .map(item => {
      const record = item as Record<string, unknown>;
      const verification = record.verification as { observedAt?: unknown } | undefined;
      if (verification && typeof verification.observedAt === 'number' && verification.observedAt <= clearedAt) {
        const cleaned = { ...record }; delete cleaned.verification; return cleaned;
      }
      return record;
    });
}
