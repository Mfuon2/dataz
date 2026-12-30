/**
 * Formats Redis TTL (seconds) as a compact human-readable remaining time:
 * takes the two largest non-zero units, e.g.:
 *   45      →  45s
 *   3661    →  1h 1m
 *   93784   →  1d 2h
 *
 * Returns null for ttl === -1 (no expiry) or ttl <= 0.
 */

type TranslateFn = (key: string, options?: Record<string, unknown>) => string;

export function formatTtl(ttl: number, t: TranslateFn): string | null {
  if (ttl === -1) return null;
  if (ttl <= 0) return null;

  const days = Math.floor(ttl / 86_400);
  const hours = Math.floor((ttl % 86_400) / 3_600);
  const minutes = Math.floor((ttl % 3_600) / 60);
  const seconds = ttl % 60;

  // Four units from largest to smallest; keep only the first two non-zero units to avoid long output
  const units: Array<[number, string]> = [
    [days, "redis.ttlDay"],
    [hours, "redis.ttlHour"],
    [minutes, "redis.ttlMinute"],
    [seconds, "redis.ttlSecond"],
  ];

  return units
    .filter(([value]) => value > 0)
    .slice(0, 2)
    .map(([value, key]) => t(key, { count: value }))
    .join(" ");
}
