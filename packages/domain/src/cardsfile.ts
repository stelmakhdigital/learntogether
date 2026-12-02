/**
 * Cards from a plain file (the reference's dictionary import): one card per
 * non-empty line, the first separator wins, and the file decides nothing else.
 * Returns lines that carry two parts; malformed lines are named, not hushed.
 */
export type ParsedPair = { cue: string; answer: string };

const SEPARATORS = ["\t", "=", " — ", " - ", ", ", "; "] as const;
export const CARD_FILE_LIMIT = 500;

export function parseCardPairs(text: string): { pairs: ParsedPair[]; skipped: number } {
  let skipped = 0;
  const pairs: ParsedPair[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "") continue;
    const sep = SEPARATORS.find((s) => line.includes(s));
    if (sep === undefined) {
      skipped += 1;
      continue;
    }
    const at = line.indexOf(sep);
    const cue = line.slice(0, at).trim();
    const answer = line.slice(at + sep.length).trim();
    if (cue === "" || answer === "") {
      skipped += 1;
      continue;
    }
    pairs.push({ cue, answer });
    if (pairs.length >= CARD_FILE_LIMIT) break;
  }
  return { pairs, skipped };
}

/** Pairs a model returned for extraction: a JSON array of two-element string
 * arrays. Anything that is not that shape is skipped, counted, and never
 * guessed at; the cap protects a deck from a model having a fit. */
export function parseExtractedPairs(raw: string): { pairs: ParsedPair[]; skipped: number } {
  const start = raw.indexOf("[");
  const end = raw.lastIndexOf("]");
  if (start === -1 || end <= start) return { pairs: [], skipped: 1 };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return { pairs: [], skipped: 1 };
  }
  if (!Array.isArray(parsed)) return { pairs: [], skipped: 1 };
  const pairs: ParsedPair[] = [];
  let skipped = 0;
  for (const item of parsed) {
    if (!Array.isArray(item) || item.length < 2 || typeof item[0] !== "string" || typeof item[1] !== "string") {
      skipped += 1;
      continue;
    }
    const cue = item[0].trim();
    const answer = item[1].trim();
    if (cue === "" || answer === "") {
      skipped += 1;
      continue;
    }
    pairs.push({ cue: cue.slice(0, 300), answer: answer.slice(0, 1_000) });
    if (pairs.length >= 40) break;
  }
  return { pairs, skipped };
}
