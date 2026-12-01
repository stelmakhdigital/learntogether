/**
 * The teacher's speech is model text: it becomes real elements here, never
 * innerHTML. The parser returns a small AST of plain strings; the renderer
 * (Prose.tsx) decides tags. Nothing in this file can carry HTML — a `<b>` in
 * the source stays the author's characters, which is the security contract
 * (docs/ui.md): the tags are fixed by code.
 */

export type MathAtom =
  | { t: "txt"; s: string }
  // Sub/sup and fractions carry parsed atoms, not raw text: a command may
  // live inside them (x^{\infty}), and refusing there too would be cruelty.
  | { t: "sub" | "sup"; atoms: MathAtom[] }
  | { t: "frac"; num: MathAtom[]; den: MathAtom[] };

export type Inline =
  | { t: "text"; s: string }
  | { t: "strong" | "em" | "code"; s: string }
  | { t: "math"; atoms: MathAtom[] }
  // The formula did not compose: the author's source goes out as it came,
  // and the screen says so. Not «not supported» — there is something to read.
  | { t: "mathfail"; s: string };

export type Block =
  | { t: "h"; inline: Inline[] }
  | { t: "p"; inline: Inline[] }
  | { t: "ul" | "ol"; items: Inline[][] }
  | { t: "quote"; inline: Inline[] }
  | { t: "code"; lines: string[] }
  | { t: "table"; head: Inline[][]; rows: Inline[][][] }
  | { t: "mathblock"; atoms: MathAtom[] }
  | { t: "mathblockfail"; s: string };

/** Glyph commands we can render without a math engine. Anything else fails. */
const GLYPHS: Record<string, string> = {
  Delta: "Δ", delta: "δ", Sigma: "Σ", sigma: "σ", alpha: "α", beta: "β", gamma: "γ",
  lambda: "λ", mu: "μ", pi: "π", rho: "ρ", tau: "τ", phi: "φ", omega: "ω",
  geq: "≥", leq: "≤", ge: "≥", le: "≤", neq: "≠", times: "×", cdot: "·", div: "÷", plusmn: "±",
  int: "∫", oint: "∮", sum: "Σ", infty: "∞", partial: "∂", nabla: "∇",
  ln: "ln", log: "log", exp: "exp", lim: "lim", max: "max", min: "min", deg: "deg",
  rightarrow: "→", to: "→", approx: "≈", propto: "∝", subset: "⊂", in_: "∈",
};

/** Parses one formula body. Returns null when the source is beyond us. */
export function parseMath(body: string): MathAtom[] | null {
  const atoms: MathAtom[] = [];
  let plain = "";
  let i = 0;
  const flush = (): void => {
    if (plain !== "") atoms.push({ t: "txt", s: plain });
    plain = "";
  };
  const braced = (from: number): { atoms: MathAtom[]; next: number } | null => {
    let text: string;
    let next: number;
    if (body[from] === "{") {
      const end = body.indexOf("}", from);
      if (end === -1) return null;
      text = body.slice(from + 1, end);
      next = end + 1;
    } else {
      if (from >= body.length) return null;
      // A bare command belongs to the script too: ^\infty is one exponent.
      const cmd = /^\\([a-zA-Z]+|.)/.exec(body.slice(from));
      if (body[from] === "\\") {
        if (cmd === null) return null;
        text = cmd[0];
        next = from + cmd[0].length;
      } else {
        text = body[from]!;
        next = from + 1;
      }
    }
    const atoms = parseMath(text);
    return atoms === null ? null : { atoms, next };
  };
  while (i < body.length) {
    const c = body[i]!;
    if (c === "\\") {
      const cmd = /^\\([a-zA-Z]+|.)/.exec(body.slice(i));
      if (cmd === null) return null;
      const name = cmd[1]!;
      if (name === "frac") {
        const num = braced(i + cmd[0].length);
        if (num === null) return null;
        const den = braced(num.next);
        if (den === null) return null;
        flush();
        atoms.push({ t: "frac", num: num.atoms, den: den.atoms });
        i = den.next;
        continue;
      }
      if (name === "," || name === ";" || name === " ") {
        plain += " ";
        i += cmd[0].length;
        continue;
      }
      const glyph = GLYPHS[name];
      if (glyph === undefined) return null;
      plain += glyph;
      i += cmd[0].length;
      continue;
    }
    if (c === "_" || c === "^") {
      const arg = braced(i + 1);
      if (arg === null) return null;
      flush();
      atoms.push({ t: c === "_" ? "sub" : "sup", atoms: arg.atoms });
      i = arg.next;
      continue;
    }
    if (c === "{" || c === "}") return null;
    plain += c;
    i += 1;
  }
  flush();
  return atoms.length > 0 ? atoms : null;
}

/** Inline pass. Runs left to right; an unmatched marker stays the author's. */
export function parseInline(text: string): Inline[] {
  const out: Inline[] = [];
  let plain = "";
  let i = 0;
  const flush = (): void => {
    if (plain !== "") out.push({ t: "text", s: plain });
    plain = "";
  };
  const close = (mark: string, from: number): number => {
    const at = text.indexOf(mark, from);
    return at === -1 || at === from ? -1 : at;
  };
  while (i < text.length) {
    const rest = text.slice(i);
    if (rest.startsWith("`")) {
      const end = close("`", i + 1);
      if (end !== -1) {
        flush();
        out.push({ t: "code", s: text.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }
    if (text[i] === "$") {
      const end = close("$", i + 1);
      // Money is not math: only a signal inside (\ ^ _ { }) or a tight span
      // (no space at the delimiters) opens a formula. «цена $5 и $10» stays
      // the author's characters.
      if (end !== -1) {
        const body = text.slice(i + 1, end);
        const mathy = /[\\^_{}]/.test(body) || !/^\s|\s$/.test(body);
        if (mathy) {
          flush();
          const atoms = parseMath(body);
          if (atoms === null) out.push({ t: "mathfail", s: body });
          else out.push({ t: "math", atoms });
          i = end + 1;
          continue;
        }
      }
    }
    let consumed = false;
    for (const mark of ["**", "*", "_"] as const) {
      // Underscore is emphasis only at a word edge: check_ask and step_open
      // are identifiers, not italics.
      if (mark === "_" && i > 0 && /[\p{L}\p{N}]/u.test(text[i - 1]!)) break;
      if (rest.startsWith(mark)) {
        const end = close(mark, i + mark.length);
        if (end !== -1) {
          flush();
          // The inner run takes no further marks: nesting is the model's habit
          // we do not need to honour to render the words.
          out.push({ t: mark === "**" ? "strong" : "em", s: text.slice(i + mark.length, end) });
          i = end + mark.length;
          consumed = true;
        }
        break;
      }
    }
    if (!consumed) {
      plain += text[i]!;
      i += 1;
    }
  }
  flush();
  return out;
}

/** True when the line opens a table row. */
const isRow = (line: string): boolean => line.startsWith("|") && line.includes("|", 1);
const isDivider = (line: string): boolean => /^\|(?:\s*:?-{2,}:?\s*\|)+$/.test(line);
const cells = (line: string): string[] =>
  line.split("|").slice(1, line.trimEnd().endsWith("|") ? -1 : undefined).map((one) => one.trim());

/** The whole speech into blocks. Never throws; leftovers are paragraphs.
 * Cached by source: the feed repaints the same speech on every local
 * keystroke, and reparsing identical text is the work that must not repeat. */
const PARSE_CACHE_MAX = 200;
const parseCache = new Map<string, Block[]>();

export function parseMarkdown(source: string): Block[] {
  const cached = parseCache.get(source);
  if (cached !== undefined) return cached;
  const blocks = parseBlocks(source);
  // Map keeps insertion order: the oldest speech leaves first. Blocks are
  // read-only for every caller — the same array is handed to every repaint.
  if (parseCache.size >= PARSE_CACHE_MAX) parseCache.delete(parseCache.keys().next().value as string);
  parseCache.set(source, blocks);
  return blocks;
}

function parseBlocks(source: string): Block[] {
  const lines = source.replaceAll("\r\n", "\n").split("\n");
  const blocks: Block[] = [];
  let para: string[] = [];
  let i = 0;
  const flushPara = (): void => {
    if (para.length > 0) {
      blocks.push({ t: "p", inline: parseInline(para.join(" ")) });
      para = [];
    }
  };
  while (i < lines.length) {
    const line = lines[i]!;
    const trimmed = line.trim();
    if (trimmed === "") {
      flushPara();
      i += 1;
      continue;
    }
    if (trimmed.startsWith("```")) {
      flushPara();
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i]!.trim().startsWith("```")) {
        body.push(lines[i]!);
        i += 1;
      }
      i += 1;
      blocks.push({ t: "code", lines: body });
      continue;
    }
    if (trimmed.startsWith("$$")) {
      flushPara();
      const body = [trimmed.slice(2, trimmed.endsWith("$$") && trimmed.length > 3 ? -2 : undefined)];
      if (!(trimmed.endsWith("$$") && trimmed.length > 3)) {
        while (i + 1 < lines.length) {
          i += 1;
          const l = lines[i]!.trim();
          if (l.endsWith("$$")) {
            body.push(l.slice(0, -2));
            break;
          }
          body.push(l);
        }
      }
      i += 1;
      const atoms = parseMath(body.join(" "));
      if (atoms === null) blocks.push({ t: "mathblockfail", s: body.join(" ").trim() });
      else blocks.push({ t: "mathblock", atoms });
      continue;
    }
    const head = /^(#{1,6})\s+(.*)$/.exec(trimmed);
    if (head !== undefined && head !== null) {
      flushPara();
      blocks.push({ t: "h", inline: parseInline(head[2]!) });
      i += 1;
      continue;
    }
    if (trimmed.startsWith(">")) {
      flushPara();
      blocks.push({ t: "quote", inline: parseInline(trimmed.replace(/^>\s?/, "")) });
      i += 1;
      continue;
    }
    if (isRow(trimmed)) {
      flushPara();
      const rows: string[][] = [];
      while (i < lines.length && isRow(lines[i]!.trim())) {
        const row = lines[i]!.trim();
        if (!isDivider(row)) rows.push(cells(row));
        i += 1;
      }
      const width = Math.max(...rows.map((row) => row.length));
      const grid = rows.map((row) => [...row, ...Array.from({ length: width - row.length }, () => "")]);
      const [headRow, ...bodyRows] = grid;
      blocks.push({
        t: "table",
        head: (headRow ?? []).map((one) => parseInline(one)),
        rows: bodyRows.map((row) => row.map((one) => parseInline(one))),
      });
      continue;
    }
    const bullet = /^[-*]\s+(.*)$/.exec(trimmed);
    if (bullet !== null) {
      flushPara();
      const items: Inline[][] = [];
      while (i < lines.length) {
        const m = /^[-*]\s+(.*)$/.exec(lines[i]!.trim());
        if (m === null) break;
        items.push(parseInline(m[1]!));
        i += 1;
      }
      blocks.push({ t: "ul", items });
      continue;
    }
    const numbered = /^\d+[.)]\s+(.*)$/.exec(trimmed);
    if (numbered !== null) {
      flushPara();
      const items: Inline[][] = [];
      while (i < lines.length) {
        const m = /^\d+[.)]\s+(.*)$/.exec(lines[i]!.trim());
        if (m === null) break;
        items.push(parseInline(m[1]!));
        i += 1;
      }
      blocks.push({ t: "ol", items });
      continue;
    }
    para.push(trimmed);
    i += 1;
  }
  flushPara();
  return blocks;
}

/** One line of plain words for the fold preview: syntax never shows there. */
export function previewText(source: string): string {
  const flat: string[] = [];
  for (const block of parseMarkdown(source)) {
    const take = (runs: Inline[]): string =>
      runs
        .map((run) =>
          run.t === "math" ? atomsToText(run.atoms) : run.t === "mathfail" ? run.s : run.s,
        )
        .join("");
    if (block.t === "p" || block.t === "h" || block.t === "quote") flat.push(take(block.inline));
    else if (block.t === "ul" || block.t === "ol") flat.push(...block.items.map(take));
    else if (block.t === "table") flat.push(...block.rows.map((row) => row.map(take).join(" · ")));
    else if (block.t === "code") flat.push(block.lines.join(" "));
    else if (block.t === "mathblock") flat.push(atomsToText(block.atoms));
    else if (block.t === "mathblockfail") flat.push(block.s);
  }
  return flat.join(" ").replace(/\s+/g, " ").trim();
}

function atomsToText(atoms: MathAtom[]): string {
  return atoms
    .map((atom) => {
      if (atom.t === "txt") return atom.s;
      if (atom.t === "frac") return `${atomsToText(atom.num)}/${atomsToText(atom.den)}`;
      return atomsToText(atom.atoms);
    })
    .join("");
}
