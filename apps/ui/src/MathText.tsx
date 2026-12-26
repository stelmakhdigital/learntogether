import katex from "katex";
import type { ReactNode } from "react";
import { inlineTree, layoutLines, segmentText, type InlineNode, type TextPart } from "./lib/math.ts";
import { Mermaid } from "./Mermaid.tsx";

/** Speech with formulas and code, rendered into real DOM: KaTeX's own API for
 * math, `<code>` for code — no HTML strings anywhere, so a lesson that talks
 * about `<div>` cannot inject one. A formula the parser refuses stays visible
 * as typed: a broken formula must not swallow the sentence around it.
 *
 * Code parts are phrasing elements styled as blocks on purpose: the same text
 * lands in a paragraph, in a list item, in a `<button>` of an option and in a
 * `<span>` of the aim card, and a `<pre>` would be illegal in half of those.
 *
 * Lists are `<span>`s with list roles for the same reason — `<ul>` cannot live
 * in an option button — and the marker stays what was said: «2)» is shown as
 * «2)», not renumbered. Single-line speech renders exactly as before, without
 * wrappers, so the ten quiet places of this component keep their own spacing. */
export function MathText({ text }: { text: string }): ReactNode {
  const lines = layoutLines(segmentText(text));
  const alone = lines.length === 1 ? lines[0] : undefined;
  if (alone !== undefined && alone.kind === "para") return nodes(inlineTree(alone.parts), "");

  const out: ReactNode[] = [];
  let run: { mark: string; parts: TextPart[] }[] = [];
  const flushRun = (key: string): void => {
    if (run.length === 0) return;
    out.push(
      <span className="md-list" role="list" key={`${key}list`}>
        {run.map((item, index) => (
          <span className="md-item" role="listitem" key={`${key}.${index}`}>
            <span className="md-mark">{item.mark}</span>
            <span>{nodes(inlineTree(item.parts), `${key}.${index}`)}</span>
          </span>
        ))}
      </span>,
    );
    run = [];
  };
  lines.forEach((line, index) => {
    if (line.kind === "item") {
      run.push(line);
      return;
    }
    flushRun(`${index}-`);
    if (line.kind === "block") out.push(partView(line.part, `${index}`));
    else out.push(<span className="md-para" key={index}>{nodes(inlineTree(line.parts), `${index}`)}</span>);
  });
  flushRun("tail");
  return out;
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

/** Which fence line means «draw this»: the first word, whatever follows it and
 * however it is capitalised. A scheme whose fence says «Mermaid» or «mermaid
 * title=…» is still a scheme, and printing it as code is exactly the report
 * «вместо схемы — куча текста». */
function isDiagram(lang: string | undefined): boolean {
  const head = (lang ?? "").trim().split(/[\s,:]/)[0] ?? "";
  return head.toLowerCase() === "mermaid";
}

function partView(part: TextPart, key: string): ReactNode {
  if (part.kind === "code") return <code key={key} className="code-inline">{part.value}</code>;
  if (part.kind === "code-block" && isDiagram(part.lang)) return <Mermaid key={key} source={part.value} />;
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
