import { TOKEN_RATE } from "@lth/domain";

/**
 * The measured chars/token course per session (item 15). In-memory on purpose:
 * it is an estimate, not a fact of the lesson — the base survives, the course
 * does not; a restart starts again from the conservative floor. One number per
 * session; the map is LRU-capped, so a thousand open tabs cannot grow it, and
 * the session that just spoke is the last to be evicted.
 */
const RATES_MAX_SESSIONS = 100;
const rates = new Map<string, number>();

export function rateOf(sessionId: string): number {
  return rates.get(sessionId) ?? TOKEN_RATE.start;
}

export function setRate(sessionId: string, rate: number): void {
  // Re-insert at the back: the lesson that just spoke is the freshest, and
  // insertion order alone decides who is evicted at the ceiling.
  rates.delete(sessionId);
  rates.set(sessionId, rate);
  if (rates.size > RATES_MAX_SESSIONS) {
    const oldest = rates.keys().next();
    if (!oldest.done) rates.delete(oldest.value);
  }
}

/** Tests only: the map is process-wide, a bounded-map test sweeps after itself. */
export function clearRatesForTests(): void {
  rates.clear();
}
