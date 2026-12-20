import katex from "katex";
import type { ReactNode } from "react";
import { inlineTree, segmentText, type InlineNode, type TextPart } from "./lib/math.ts";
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
  return nodes(inlineTree(segmentText(text)), "");
}

function nodes(list: readonly InlineNode[], key: string): ReactNode {
  return list.map((node, index) => nodeView(node, `${key}.${index}`));
}

function nodeView(node: InlineNode, key: string): ReactNode {
  switch (node.kind) {
    case "plain":
      return <span key={key}>{node.text}</span>;
    case "strong":
      return <strong key={key}>{nodes(node.nodes, key)}</strong>;
    case "em":
      return <em key={key}>{nodes(node.nodes, key)}</em>;
    case "part":
      return partView(node.part, key);
  }
}

function partView(part: TextPart, key: string): ReactNode {
  if (part.kind === "code") return <code key={key} className="code-inline">{part.value}</code>;
  if (part.kind === "code-block" && part.lang === "mermaid") return <Mermaid key={key} source={part.value} />;
  if (part.kind === "code-block")
    return (
      <span key={key} className="code-wrap" {...(part.lang === undefined ? {} : { ["data-lang"]: part.lang })}>
        <code className="code-block">{part.value}</code>
      </span>
    );
  return <MathSpan key={key} tex={part.value} block={part.kind === "math-block"} />;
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
