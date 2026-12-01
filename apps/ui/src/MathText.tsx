import katex from "katex";
import type { ReactNode } from "react";
import { segmentMath } from "./lib/math.ts";

/** Text with formulas rendered into real DOM by KaTeX's own API — no HTML
 * strings anywhere. A formula the parser refuses stays visible as typed:
 * a broken formula must not swallow the sentence around it. */
export function MathText({ text }: { text: string }): ReactNode {
  return segmentMath(text).map((part, index) =>
    part.kind === "text" ? (
      <span key={index}>{part.value}</span>
    ) : (
      <MathSpan key={index} tex={part.value} block={part.kind === "math-block"} />
    ),
  );
}


function MathSpan(props: { tex: string; block: boolean }): React.ReactElement {
  return (
    <span
      ref={(node) => {
        if (node === null || node.childElementCount > 0) return;
        try {
          katex.render(props.tex, node, { displayMode: props.block, throwOnError: false });
        } catch {
          node.textContent = props.tex;
        }
      }}
      className={props.block ? "math math-block" : "math"}
    />
  );
}
