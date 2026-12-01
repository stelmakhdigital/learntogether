import test from "node:test";
import assert from "node:assert/strict";
import { segmentMath } from "../src/lib/math.ts";

test("formulas split out of teacher speech, plain text stays plain", () => {
  assert.deepEqual(segmentMath("просто текст"), [{ kind: "text", value: "просто текст" }]);
  assert.deepEqual(segmentMath("энергия $E=mc^2$ всем"), [
    { kind: "text", value: "энергия " },
    { kind: "math", value: "E=mc^2" },
    { kind: "text", value: " всем" },
  ]);
  assert.deepEqual(segmentMath("$$\\int_0^1 x\\,dx$$"), [{ kind: "math-block", value: "\\int_0^1 x\\,dx" }]);
  assert.deepEqual(segmentMath("$a$ и $b$"), [
    { kind: "math", value: "a" },
    { kind: "text", value: " и " },
    { kind: "math", value: "b" },
  ]);
  // A lone dollar is text, not a swallowed sentence.
  assert.deepEqual(segmentMath("цена $5 и $6"), [
    { kind: "text", value: "цена $5 и $6" },
  ]);
});
