import test from "node:test";
import assert from "node:assert/strict";
import { DENIAL_HINT } from "@lth/data";
import { TOOLS } from "../src/teach/tools/run.ts";

/**
 * A refusal hint is read by the model as an instruction: «вот что делает код
 * пригодным». A call named there which the registry does not have is a dead end
 * the model has to discover by itself — so the rule is checked, not remembered.
 */
const CALL = /\b([a-z][a-z0-9_]{2,})\s*\(/g;

test("every tool call a refusal hint names exists in the registry", () => {
  const known = new Set(TOOLS.map((tool) => tool.name));
  const found: string[] = [];
  const dangling: string[] = [];

  for (const [code, hint] of Object.entries(DENIAL_HINT)) {
    for (const match of hint.matchAll(CALL)) {
      const name = match[1]!;
      found.push(name);
      if (!known.has(name)) dangling.push(`${code}: ${name}(`);
    }
  }

  assert.deepEqual(dangling, [], "подсказка зовёт инструмент, которого нет");
  // Без этого проверка могла бы стать пустой: ни одного вызова — и всё зелено.
  // Сегодня подсказки зовут три инструмента; станет меньше — правило деградирует
  // молча, и этот страж поднимет шум.
  assert.ok(found.length >= 3, `правилу нечего проверять: найдено вызовов ${found.length} (${found.join(", ")})`);
});

test("a hint whose path is not a tool says so in words, not by an invented call", () => {
  // Самообъяснение приносит ученик с ответом; инструмента с таким именем нет,
  // и подсказка обязана это называть — раньше она звала finish_lesson(…).
  const hint = DENIAL_HINT.self_explanation_missing;
  assert.doesNotMatch(hint, /finish_lesson/);
  assert.match(hint, /reasoning/, "путь назван: полем какого ответа он приходит");
});
