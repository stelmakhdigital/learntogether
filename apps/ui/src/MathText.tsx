import katex from "katex";
import type { ReactNode } from "react";
import { segmentText, splitEmph } from "./lib/math.ts";
import { Mermaid } from "./Mermaid.tsx";

/** Speech with formulas and code, rendered into real DOM: KaTeX's own API for
 * math, `<code>` for code — no HTML strings anywhere, so a lesson that talks
 * about `<div>` cannot inject one. A formula the parser refuses stays visible
 * as typed: a broken formula must not swallow the sentence around it.
 *
 * Code parts are phrasing elements styled as blocks on purpose: the same text
 * lands in a paragraph, in a list item, in a `<button>` of an option and in a
 * `<span>` of the aim card, and a `<pre>` would be illegal in half of those. */
export function MathText({ text }: { text: string }): ReactNode {
  return segmentText(text).map((part, index) => {
    if (part.kind === "text") return <span key={index}>{emph(part.value)}</span>;
    if (part.kind === "code") return <code key={index} className="code-inline">{part.value}</code>;
    if (part.kind === "code-block" && part.lang === "mermaid")
      return <Mermaid key={index} source={part.value} />;
    if (part.kind === "code-block")
      return (
        <span key={index} className="code-wrap" {...(part.lang === undefined ? {} : { ["data-lang"]: part.lang })}>
          <code className="code-block">{part.value}</code>
        </span>
      );
    return <MathSpan key={index} tex={part.value} block={part.kind === "math-block"} />;
  });
}


/** Teacher's **bold** and *italics* become real elements via splitEmph. */
function emph(value: string): ReactNode {
  return splitEmph(value).map((piece, index) => {
    if (piece.mark === "strong") return <strong key={index}>{piece.text}</strong>;
    if (piece.mark === "em") return <em key={index}>{piece.text}</em>;
    return <span key={index}>{piece.text}</span>;
  });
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
