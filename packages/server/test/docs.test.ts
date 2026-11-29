import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * Documents point at each other and at code. A file that was written once and
 * never committed reads exactly like one that still exists, so the references
 * are checked rather than trusted.
 */
const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
// Источники — что есть на диске, а не что помянуто в списке: пропавший документ
// перестаёт быть источником, но ссылка на него из живого файла даёт красное.
// roadmap.md среди источников его нет: план имеет право называть файл, который
// ещё предстоит написать, память и документы — нет.
const SOURCES = ["PROJECT_MEMORY.md", ...readdirSync(`${ROOT}docs`, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => `docs/${e.name}`)];

test("every document a document points at is on disk", () => {
  const missing: string[] = [];

  for (const source of SOURCES) {
    const text = readFileSync(`${ROOT}${source}`, "utf8");
    for (const match of text.matchAll(/docs\/([\w-]+\.md)/g)) {
      const target = match[0]!;
      if (!existsSync(`${ROOT}${target}`)) missing.push(`${source} → ${target}`);
    }
  }

  assert.deepEqual(missing, []);
});
