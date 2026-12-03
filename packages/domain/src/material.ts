/**
 * Material becomes addressable before anyone reads it. The split is a rule, not
 * a model call: the same bytes must produce the same fragment ids tomorrow, in
 * CI, and on a machine with no model at all — otherwise coverage numbers drift
 * and a fragment marked today points at nothing next week (M-15).
 */

export const FRAGMENT_MAX = 1500;
// Reachable on purpose: MATERIAL_LIMIT is 200k signs, and 120 × 1500 bites
// exactly where a maximum file needs naming a tail (M-15).
export const FRAGMENT_CAP = 120;
export const EXCERPT_MAX = 300;

export type FragmentSeed = { idx: number; chars: number; heading: string; excerpt: string };

/** Blocks: blank lines separate paragraphs, a heading starts a block and names
 * it — a person scanning uncovered fragments reads headings, not offsets. */
function blocks(text: string): { heading: string; body: string }[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const out: { heading: string; body: string }[] = [];
  let heading = "";
  let body: string[] = [];
  const flush = (): void => {
    const joined = body.join("\n").trim();
    body = [];
    if (joined === "" && heading === "") return;
    out.push({ heading, body: joined });
  };
  for (const line of lines) {
    const head = /^\s{0,3}#{1,6}\s+(.*)$/.exec(line);
    if (head !== null) {
      flush();
      heading = head[1]!.trim().slice(0, 200);
      continue;
    }
    if (line.trim() === "") {
      flush();
      continue;
    }
    body.push(line);
  }
  flush();
  return out.filter((block) => block.body !== "" || block.heading !== "");
}

/** A block longer than a fragment is cut on sentences, then on whitespace —
 * never dropped, never left over the cap. */
function pieces(body: string): string[] {
  if (body.length <= FRAGMENT_MAX) return [body];
  const out: string[] = [];
  let current = "";
  for (const part of body.split(/(?<=[.!?])\s+|\n/)) {
    const chunk = part.trim();
    if (chunk === "") continue;
    if (chunk.length > FRAGMENT_MAX) {
      for (let i = 0; i < chunk.length; i += FRAGMENT_MAX) out.push(chunk.slice(i, i + FRAGMENT_MAX));
      continue;
    }
    if (current === "") current = chunk;
    else if (current.length + chunk.length + 1 <= FRAGMENT_MAX) current = `${current} ${chunk}`;
    else {
      out.push(current);
      current = chunk;
    }
  }
  if (current !== "") out.push(current);
  return out;
}

const excerptOf = (text: string): string => text.replace(/\s+/g, " ").trim().slice(0, EXCERPT_MAX);

export function splitMaterial(text: string): { fragments: FragmentSeed[]; capped: boolean } {
  const fragments: FragmentSeed[] = [];
  let bucket = "";
  let bucketHeading = "";
  let capped = false;

  const push = (heading: string, body: string): boolean => {
    if (fragments.length >= FRAGMENT_CAP) {
      capped = true;
      return false;
    }
    const full = heading === "" ? body : `${heading}\n${body}`;
    fragments.push({ idx: fragments.length + 1, chars: full.length, heading, excerpt: excerptOf(body) });
    return true;
  };

  const carry = (heading: string, body: string): boolean => {
    if (bucket === "") {
      bucket = body;
      bucketHeading = heading;
      return true;
    }
    const joined = `${bucket}\n\n${body}`;
    if (joined.length <= FRAGMENT_MAX && (bucketHeading === "" || heading === "" || bucketHeading === heading)) {
      bucket = joined;
      if (bucketHeading === "") bucketHeading = heading;
      return true;
    }
    const ok = push(bucketHeading, bucket);
    bucket = body;
    bucketHeading = heading;
    return ok;
  };

  for (const block of blocks(text)) {
    for (const piece of pieces(block.body)) {
      if (!carry(block.heading === block.body ? "" : block.heading, piece)) break;
    }
  }
  if (bucket !== "" && fragments.length < FRAGMENT_CAP) push(bucketHeading, bucket);
  return { fragments, capped };
}
