/** Teacher speech carries three things a paragraph cannot hold: formulas
 * ($...$, $$...$$), inline code (`res, err := f(x)`) and fenced code blocks
 * (```go ... ```). Segmentation is ours and pure: the renderer only receives
 * finished parts and turns them into real elements — nothing is ever parsed
 * back out of HTML.
 *
 * Code wins over math: `$x$` inside backticks is a name, not a formula. Inline
 * math may not touch whitespace at its borders — «цена $5 и $6» is money, not
 * a formula. An unopened fence or a stray tick stays exactly as typed. */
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
