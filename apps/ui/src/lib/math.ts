/** Teacher speech carries three things a paragraph cannot hold: formulas
 * ($...$, $$...$$), inline code (`res, err := f(x)`) and fenced code blocks
 * (```go ... ```). Segmentation is ours and pure: the renderer only receives
 * finished parts and turns them into real elements — nothing is ever parsed
 * back out of HTML.
 *
 * Code wins over math: `$x$` inside backticks is a name, not a formula. Inline
 * math may not touch whitespace at its borders — «цена $5 и $6» is money, not
 * a formula. A stray tick stays exactly as typed; an opened fence that never
 * closes is the rest of the text — it shows as code, not as raw backticks. */
export type TextPart =
  | { kind: "text"; value: string }
  | { kind: "math"; value: string }
  | { kind: "math-block"; value: string }
  | { kind: "code"; value: string }
  | { kind: "code-block"; value: string; lang?: string };

export function segmentText(text: string): TextPart[] {
  const parts: TextPart[] = [];
  let plain = "";
  let i = 0;
  /* A block part sits on its own line: the blank lines the writer put around
     the fence would otherwise stack with the block's own margin. */
  const flush = (): void => {
    if (plain !== "") {
      const last = parts[parts.length - 1];
      /* only a block part eats the blank lines around it; an inline formula
         sits inside its line, and swallowing the \n after it glued «2.» to the
         previous option («(2x+1)^22.») in numbered check prompts */
      const blockish = last !== undefined && (last.kind === "code-block" || last.kind === "math-block");
      const value = blockish ? plain.replace(/^\n+/, "") : plain;
      if (value !== "") parts.push({ kind: "text", value });
      plain = "";
    }
  };
  const pushBlock = (part: TextPart): void => {
    flush();
    const last = parts[parts.length - 1];
    if (last !== undefined && last.kind === "text") last.value = last.value.replace(/\n+$/, "");
    if (last !== undefined && last.value === "") parts.pop();
    parts.push(part);
  };
  while (i < text.length) {
    if (text.startsWith("```", i)) {
      const end = text.indexOf("```", i + 3);
      if (end === -1) {
        /* Забор открыт и не закрыт: оборот обрезан (потолок поля, «стоп»,
           оборванная модель). Держать это текстом с палками — значit показывать
           опечатку вместо ответа; остаток читается кодом. */
        const nl = text.indexOf("\n", i + 3);
        if (nl !== -1) {
          const lang = text.slice(i + 3, nl).trim();
          const body = text.slice(nl + 1).replace(/\n+$/, "");
          if (body !== "") pushBlock({ kind: "code-block", value: body, ...(lang === "" ? {} : { lang }) });
          i = text.length;
          continue;
        }
      }
      if (end !== -1) {
        const inner = text.slice(i + 3, end);
        const nl = inner.indexOf("\n");
        // The first fence line may name the language; a fence without a second
        // line is prose that merely mentions triple ticks.
        if (nl !== -1) {
          const lang = inner.slice(0, nl).trim();
          const body = inner.slice(nl + 1).replace(/^\n+|\n+$/g, "");
          pushBlock({ kind: "code-block", value: body, ...(lang === "" ? {} : { lang }) });
          i = end + 3;
          continue;
        }
      }
    }
    if (text[i] === "`") {
      const end = text.indexOf("`", i + 1);
      const inner = end === -1 ? "" : text.slice(i + 1, end);
      if (end !== -1 && inner !== "" && !inner.includes("\n")) {
        flush();
        parts.push({ kind: "code", value: inner });
        i = end + 1;
        continue;
      }
    }
    if (text[i] === "$") {
      const block = text.startsWith("$$", i);
      const marker = block ? "$$" : "$";
      const end = text.indexOf(marker, i + marker.length);
      if (end !== -1) {
        const value = text.slice(i + marker.length, end);
        const usable = block ? value.trim() !== "" : value !== "" && !/^\s|\s$/.test(value) && !value.includes("\n");
        if (usable) {
          if (block) pushBlock({ kind: "math-block", value });
          else {
            flush();
            parts.push({ kind: "math", value });
          }
          i = end + marker.length;
          continue;
        }
      }
    }
    plain += text[i];
    i += 1;
  }
  flush();
  return parts;
}

/** Teacher speech marks words the markdown way: **bold**, *italics*. The marks
 * are split here, into a tree, and the renderer turns the tree into real
 * elements — so the asterisks never reach the eye and no HTML string is built.
 *
 * The tree takes the parts of segmentText, not a plain string: **«даёт `T`»**
 * is one emphasis with a code atom inside it, and splitting each text run on
 * its own would leave «**» stranded on both sides of the code and print them.
 * Runs are therefore assembled across parts. A run that never met its closing
 * mark, or that tried to cross a line or a code block, is put back as typed:
 * a stray asterisk is a typo, not a reason to bold half the lesson. */
export type InlineNode =
  | { kind: "plain"; text: string }
  | { kind: "strong"; nodes: InlineNode[] }
  | { kind: "em"; nodes: InlineNode[] }
  | { kind: "part"; part: TextPart };

export function inlineTree(parts: readonly TextPart[]): InlineNode[] {
  const out: InlineNode[] = [];
  const open: { mark: "strong" | "em"; nodes: InlineNode[] }[] = [];
  const target = (): InlineNode[] => {
    const last = open[open.length - 1];
    return last === undefined ? out : last.nodes;
  };
  const emit = (node: InlineNode): void => {
    target().push(node);
  };
  /** The run met a line break, a block or the end of the text instead of its
     closing mark: it was never markup, so its opening asterisks go back as
     typed — and no closing pair is invented, the screen shows what was said. */
  const dropLiteral = (): void => {
    const run = open[open.length - 1];
    if (run === undefined) return;
    open.pop();
    target().push({ kind: "plain", text: run.mark === "strong" ? "**" : "*" }, ...run.nodes);
  };
  /** Closes the innermost open run of this mark, whatever is nested inside it:
     those runs never met their own mark and go back as typed. */
  const close = (mark: "strong" | "em"): void => {
    let index = open.length - 1;
    while (index >= 0 && open[index]?.mark !== mark) index -= 1;
    if (index < 0) return;
    while (open.length - 1 > index) dropLiteral();
    const run = open.pop() as { mark: "strong" | "em"; nodes: InlineNode[] };
    if (run.nodes.length === 0) {
      const sign = run.mark === "strong" ? "**" : "*";
      target().push({ kind: "plain", text: `${sign}${sign}` });
      return;
    }
    target().push({ kind: run.mark, nodes: run.nodes });
  };
  for (const part of parts) {
    if (part.kind !== "text") {
      // A block ends every run: bold never reaches around a code block.
      const blockish = part.kind === "code-block" || part.kind === "math-block";
      while (blockish && open.length > 0) dropLiteral();
      emit({ kind: "part", part });
      continue;
    }
    for (const piece of part.value.split(/(\*\*|\*)/)) {
      if (piece === "**" || piece === "*") {
        const mark = piece === "**" ? ("strong" as const) : ("em" as const);
        if (open.some((run) => run.mark === mark)) close(mark);
        else open.push({ mark, nodes: [] });
        continue;
      }
      if (piece === "") continue;
      // A line break ends every run, so a run never spans paragraphs.
      if (piece.includes("\n")) {
        while (open.length > 0) dropLiteral();
      }
      emit({ kind: "plain", text: piece });
    }
  }
  while (open.length > 0) dropLiteral();
  return out;
}

/** Speech is not one paragraph. The teacher writes lists, and the eye needs a
 * column, not a heap — so lines are found here: on real line breaks and on the
 * markers the model crammed into one line («…ресивера:- `T` → … - `*T` → …»,
 * «…путаю: 1. Магия с `*T` … 2. У value-ресивера …»). A marker stays exactly as
 * it was said — «2)» remains «2)», nothing is renumbered by hand.
 *
 * One marker in the middle of a sentence is not a list: «5 - 3 = 2», «см. п. 1.
 * ниже» stay prose. A split needs a second candidate on the same line and an
 * item-looking start after the marker (a capital letter, a bracket, or code) —
 * or markers that count up without gaps, which is a numbering no one writes by
 * accident and which stands even in front of a lowercase word. */
export type Line =
  | { kind: "para"; parts: TextPart[] }
  | { kind: "item"; mark: string; parts: TextPart[] }
  | { kind: "block"; part: TextPart };

const MARKER = /(?:^|(?<=[\s:;\u00a0]))(\(\d{1,2}\)|[-*\u2022]|\d{1,2}[.)])(?=[ \t])/g;
const ITEM_START = /^[\u0410-\u042fA-Z(\u201c\u00ab]/;

const blockish = (part: TextPart): boolean => part.kind === "code-block" || part.kind === "math-block";

type Piece = { mark: string | null; parts: TextPart[] };

/** A marker candidate: where it was found, what was said, and the count behind
 * a numbered marker (a bullet has none). */
type Cut = { part: number; at: number; mark: string; len: number; num: number | null };

/** «1.», «2)», «(3)» carry a count; «-», «*», «•» carry none. Years and version
 * numbers are out of the marker shape already, so nothing here reads «(1991)». */
function markerNumber(mark: string): number | null {
  const digits = /^\(?(\d{1,2})[.)]?$/.exec(mark);
  return digits === null ? null : Number(digits[1]);
}

export function layoutLines(parts: readonly TextPart[]): Line[] {
  const rows: (TextPart[] | { block: TextPart })[] = [];
  let row: TextPart[] = [];
  const endRow = (): void => {
    rows.push(row);
    row = [];
  };
  for (const part of parts) {
    // a block stands on its own line: the blank lines around it are already eaten
    if (blockish(part)) {
      endRow();
      rows.push({ block: part });
      continue;
    }
    if (part.kind !== "text") {
      row.push(part);
      continue;
    }
    part.value.split("\n").forEach((seg, index) => {
      if (index > 0) endRow();
      if (seg !== "") row.push({ kind: "text", value: seg });
    });
  }
  endRow();

  const out: Line[] = [];
  for (const item of rows) {
    if ("block" in item) {
      out.push({ kind: "block", part: item.block });
      continue;
    }
    for (const piece of splitRow(item)) {
      if (piece.parts.length === 0) continue;
      out.push(
        piece.mark === null
          ? { kind: "para", parts: piece.parts }
          : { kind: "item", mark: piece.mark, parts: piece.parts },
      );
    }
  }
  return out;
}

/** One row of speech into pieces: a paragraph and any number of items. */
function splitRow(row: readonly TextPart[]): Piece[] {
  const cuts: Cut[] = [];
  row.forEach((part, index) => {
    if (part.kind !== "text") return;
    MARKER.lastIndex = 0;
    for (let m = MARKER.exec(part.value); m !== null; m = MARKER.exec(part.value)) {
      const mark = m[1] as string;
      cuts.push({ part: index, at: m.index, mark, len: m[0].length, num: markerNumber(mark) });
    }
  });
  /** what stands right behind the mark, spaces skipped */
  const behind = (cut: Cut): string => {
    const owner = row[cut.part];
    if (owner === undefined || owner.kind !== "text") return "";
    return owner.value.slice(cut.at + cut.len).replace(/^[ \t]+/, "");
  };
  /* «(1) случай… (2) случай…» is how an enumeration gets squeezed into one line,
     and its words are ordinary lowercase: no item-start test rescues it. What
     rescues it is a count that starts at one and climbs without gaps — a
     numbering nobody writes by accident, and a cross-reference («в формуле (2) и
     далее (3)») never opens with (1). A digit behind the mark is a number cut in
     half («обновлено 12. 03 и 13. 04»), and stays prose. */
  const numbered = cuts.filter((cut) => cut.num !== null);
  const counted =
    numbered.length >= 2 &&
    numbered[0]?.num === 1 &&
    numbered.every((cut, index) => {
      if (/^\d/.test(behind(cut))) return false;
      if (index === 0) return true;
      const prev = numbered[index - 1];
      return prev !== undefined && prev.num !== null && cut.num === prev.num + 1;
    });
  const accepted = cuts.filter((cut, index) => {
    if (index === 0 && cut.at === 0) return true;
    if (cuts.length < 2) return false;
    if (counted && cut.num !== null) return true;
    const rest = behind(cut);
    // either a word that opens an item, or code / a formula right behind the mark
    if (rest !== "") return ITEM_START.test(rest);
    const next = row[cut.part + 1];
    return next !== undefined && next.kind !== "text";
  });

  const pieces: Piece[] = [];
  let mark: string | null = null;
  let parts: TextPart[] = [];
  const flush = (): void => {
    const trimmed = trimEnds(parts);
    if (trimmed.length > 0) pieces.push({ mark, parts: trimmed });
    parts = [];
  };
  let next = 0;
  row.forEach((part, index) => {
    if (part.kind !== "text") {
      parts.push(part);
      return;
    }
    let from = 0;
    while (next < accepted.length && accepted[next]?.part === index) {
      const cut = accepted[next] as Cut;
      parts.push({ kind: "text", value: part.value.slice(from, cut.at) });
      flush();
      mark = cut.mark;
      const body = part.value.slice(cut.at + cut.len);
      from = cut.at + cut.len + (/^[ \t]+/.exec(body)?.[0].length ?? 0);
      next += 1;
    }
    if (from < part.value.length) parts.push({ kind: "text", value: part.value.slice(from) });
  });
  flush();
  return pieces;
}

/** A row never carries a line break here, so its edges are plain spaces. */
function trimEnds(parts: readonly TextPart[]): TextPart[] {
  const out = [...parts];
  const first = out[0];
  if (first !== undefined && first.kind === "text") {
    const value = first.value.replace(/^ +/, "");
    if (value === "") out.shift();
    else out[0] = { kind: "text", value };
  }
  const last = out[out.length - 1];
  if (last !== undefined && last.kind === "text") {
    const value = last.value.replace(/ +$/, "");
    if (value === "") out.pop();
    else out[out.length - 1] = { kind: "text", value };
  }
  return out.filter((part) => part.kind !== "text" || part.value !== "");
}
