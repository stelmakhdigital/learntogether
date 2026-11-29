import type { Block, Inline, MathAtom } from "./markdown.ts";
import { parseMarkdown } from "./markdown.ts";
import type { Key } from "./i18n.ts";

type Translate = (key: Key, params?: Record<string, string | number>) => string;

/**
 * The teacher's speech as real elements (docs/ui.md): the parser fixed the
 * tags, this file only maps AST → JSX. There is no dangerouslySetInnerHTML
 * here or anywhere: a `<b>` from the model stays readable characters.
 */
export function Prose({ text, t }: { text: string; t: Translate }) {
  return (
    <div className="prose">
      {parseMarkdown(text).map((block, index) => (
        <BlockView key={index} block={block} t={t} />
      ))}
    </div>
  );
}

function BlockView({ block, t }: { block: Block; t: Translate }) {
  switch (block.t) {
    case "h":
      // The model's heading is the document's h2: the screen title is h1, and
      // heading order is an axe rule, not taste.
      return <h2>{block.inline.map((run, i) => <RunView key={i} run={run} t={t} />)}</h2>;
    case "p":
      return <p>{block.inline.map((run, i) => <RunView key={i} run={run} t={t} />)}</p>;
    case "ul":
      return <ul>{block.items.map((item, i) => <li key={i}>{item.map((run, j) => <RunView key={j} run={run} t={t} />)}</li>)}</ul>;
    case "ol":
      return <ol>{block.items.map((item, i) => <li key={i}>{item.map((run, j) => <RunView key={j} run={run} t={t} />)}</li>)}</ol>;
    case "quote":
      return <blockquote>{block.inline.map((run, i) => <RunView key={i} run={run} t={t} />)}</blockquote>;
    case "code":
      // A wide block scrolls inside itself; the 70ch column never breaks.
      return (
        <pre tabIndex={0}>
          <code>{block.lines.join("\n")}</code>
        </pre>
      );
    case "table":
      return (
        // A region that scrolls must be reachable by keyboard: tabindex=0.
        <div className="table-scroll" tabIndex={0}>
          <table>
            <thead>
              <tr>
                {block.head.map((cell, i) => (
                  <th key={i}>{cell.map((run, j) => <RunView key={j} run={run} t={t} />)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, i) => (
                <tr key={i}>
                  {row.map((cell, j) => (
                    <td key={j}>{cell.map((run, k) => <RunView key={k} run={run} t={t} />)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "mathblock":
      return (
        <div className="math-block" role="math" tabIndex={0}>
          {block.atoms.map((atom, i) => <AtomView key={i} atom={atom} />)}
        </div>
      );
    case "mathblockfail":
      return <MathFail source={block.s} t={t} />;
  }
}

function RunView({ run, t }: { run: Inline; t: Translate }) {
  switch (run.t) {
    case "text":
      return <>{run.s}</>;
    case "strong":
      return <strong>{run.s}</strong>;
    case "em":
      return <em>{run.s}</em>;
    case "code":
      return <code>{run.s}</code>;
    case "math":
      return (
        <span className="math-inline" role="math">
          {run.atoms.map((atom, i) => <AtomView key={i} atom={atom} />)}
        </span>
      );
    case "mathfail":
      return <MathFail source={run.s} t={t} />;
  }
}

function MathFail({ source, t }: { source: string; t: Translate }) {
  // No typesetting verdict — just the author's own signs, said out loud.
  return (
    <span className="math-fail">
      <code>{source}</code> <span className="muted math-fail-note">{t("prose.mathfail")}</span>
    </span>
  );
}

function AtomView({ atom }: { atom: MathAtom }) {
  switch (atom.t) {
    case "txt":
      return <>{atom.s}</>;
    case "sub":
      return <sub>{atom.atoms.map((one, i) => <AtomView key={i} atom={one} />)}</sub>;
    case "sup":
      return <sup>{atom.atoms.map((one, i) => <AtomView key={i} atom={one} />)}</sup>;
    case "frac":
      // One inline-flex atom: a line break lands before or after it, never
      // through the fraction.
      return (
        <span className="frac">
          <span className="frac-num">{atom.num.map((one, i) => <AtomView key={i} atom={one} />)}</span>
          <span className="frac-den">{atom.den.map((one, i) => <AtomView key={i} atom={one} />)}</span>
        </span>
      );
  }
}
