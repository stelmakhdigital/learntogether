/** Teacher speech may carry formulas in $...$ (inline) and $$...$$ (block).
 * Segmentation is ours and pure: the renderer only receives finished parts,
 * and math never reaches the DOM as a raw string. Inline math may not touch
 * whitespace at its borders — «цена $5 и $6» is money, not a formula. */
export type TextPart = { kind: "text" | "math" | "math-block"; value: string };

export function segmentMath(text: string): TextPart[] {
  const parts: TextPart[] = [];
  let plain = "";
  let i = 0;
  const flush = (): void => {
    if (plain !== "") {
      parts.push({ kind: "text", value: plain });
      plain = "";
    }
  };
  while (i < text.length) {
    if (text[i] === "$") {
      const block = text.startsWith("$$", i);
      const marker = block ? "$$" : "$";
      const end = text.indexOf(marker, i + marker.length);
      if (end !== -1) {
        const value = text.slice(i + marker.length, end);
        const usable = block ? value.trim() !== "" : value !== "" && !/^\s|\s$/.test(value) && !value.includes("\n");
        if (usable) {
          flush();
          parts.push({ kind: block ? "math-block" : "math", value });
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
