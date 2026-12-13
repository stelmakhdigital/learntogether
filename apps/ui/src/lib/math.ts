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

/** Teachers write **bold** and *italics* the markdown way in plain speech.
 * This splits a text run into marked pieces; the renderer turns them into real
 * elements, so the asterisks never reach the eye and no HTML string is built. */
export type EmphPiece = { mark: "strong" | "em" | "plain"; text: string };

export function splitEmph(value: string): EmphPiece[] {
  return value
    .split(/(\*\*[^*\n]+\*\*|\*[^*\n]+\*)/g)
    .filter((part) => part !== "")
    .map((part) => {
      if (part.startsWith("**") && part.endsWith("**")) return { mark: "strong", text: part.slice(2, -2) } as const;
      if (part.startsWith("*") && part.endsWith("*")) return { mark: "em", text: part.slice(1, -1) } as const;
      return { mark: "plain", text: part } as const;
    });
}
