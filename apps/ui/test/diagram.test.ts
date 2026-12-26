import test from "node:test";
import assert from "node:assert/strict";
import { normalizeDiagram } from "../src/lib/diagram.ts";

test("backticks are markup of prose and never reach a diagram", () => {
  // the lesson turn that lost its picture: a label opening with a code span is
  // something mermaid refuses to parse, and the scheme fell back to raw text
  const source =
    'flowchart TD\n    A["Что меняем?"] -->|да| B["`*T`"]\n    A -->|нет| C["`nil` значит: нет значения"]';
  const clean = normalizeDiagram(source);
  assert.ok(!clean.includes("`"), "палок в исходнике схемы не остаётся");
  assert.ok(clean.includes('"*T"'), "указатель читается как *T");
  assert.ok(clean.includes('"nil значит: нет значения"'), "подпись узла остаётся подписью");
});

test("a line that only says «and so on» is not a statement", () => {
  const source = 'flowchart TD\n  A["x"] --> B["y"]\n   …\n  ...\n';
  assert.equal(normalizeDiagram(source), 'flowchart TD\n  A["x"] --> B["y"]');
  // an ellipsis inside a label is part of what was said, and it stays
  assert.equal(
    normalizeDiagram('flowchart TD\n  A["x … y"] --> B'),
    'flowchart TD\n  A["x … y"] --> B',
  );
});

test("a clean scheme comes back untouched: only markup is removed", () => {
  const source = 'stateDiagram-v2\n  [*] --> Ready\n  Ready --> Done: tick\n';
  assert.equal(normalizeDiagram(source), source.trim());
  // edges and lines survive exactly, so nothing can be redrawn into another shape
  const source2 = 'flowchart LR\n  A-->B\n  B-->C\n';
  assert.equal(normalizeDiagram(source2).split("-->").length - 1, 2);
});
