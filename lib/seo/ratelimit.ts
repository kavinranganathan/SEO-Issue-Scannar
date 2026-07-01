/**
 * Lightweight in-memory rate limiting and global concurrency control.
 *
 * IMPORTANT: state lives in a single process. On a multi-instance serverless
 * deployment this limits per-instance, not globally — it is a first line of
 * defense, not a hard guarantee. For strict global limits, back this with a
 * shared store (e.g. a Marketplace Redis) or put Vercel Firewall / BotID in
 * front of the route.
 */

interface Bucket {
  tokens: number;
  updatedAt: number;
}

const RATE_CAPACITY = 5; // burst
const RATE_REFILL_PER_SEC = 1 / 12; // ~5 scans/min sustained
const MAX_CONCURRENT_SCANS = 4;

const buckets = new Map<string, Bucket>();
let activeScans = 0;

/** Token-bucket check. Returns true if the request is allowed. */
export function checkRateLimit(key: string, now: number = Date.now()): boolean {
  const bucket = buckets.get(key) ?? { tokens: RATE_CAPACITY, updatedAt: now };
  const elapsedSec = (now - bucket.updatedAt) / 1000;
  bucket.tokens = Math.min(RATE_CAPACITY, bucket.tokens + elapsedSec * RATE_REFILL_PER_SEC);
  bucket.updatedAt = now;

  if (bucket.tokens < 1) {
    buckets.set(key, bucket);
    return false;
  }
  bucket.tokens -= 1;
  buckets.set(key, bucket);
  return true;
}

/** Try to reserve a global scan slot. Returns a release fn, or null if full. */
export function acquireScanSlot(): (() => void) | null {
  if (activeScans >= MAX_CONCURRENT_SCANS) return null;
  activeScans++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeScans--;
  };
}

export function activeScanCount(): number {
  return activeScans;
}
