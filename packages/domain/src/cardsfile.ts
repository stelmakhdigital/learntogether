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
