import { TOKEN_RATE } from "@lth/domain";

/**
 * The measured chars/token course per session (item 15). In-memory on purpose:
 * it is an estimate, not a fact of the lesson — the base survives, the course
 * does not; a restart starts again from the conservative floor. One number per
 * session, bounded by the number of sessions a single process ever serves.
 */
const rates = new Map<string, number>();

export function rateOf(sessionId: string): number {
  return rates.get(sessionId) ?? TOKEN_RATE.start;
}

export function setRate(sessionId: string, rate: number): void {
  rates.set(sessionId, rate);
}
