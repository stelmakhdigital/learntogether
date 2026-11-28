import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { fixedClock, newId, systemClock } from "../src/index.ts";

const root = resolve(fileURLToPath(new URL(".", import.meta.url)), "../../..");
const script = join(root, "scripts/check-layers.mjs");

test("identifiers are opaque but carry a readable prefix", () => {
  const id = newId("step");
  assert.match(id, /^step_[0-9a-f-]{36}$/);
  const seen = new Set<string>();
  for (let i = 0; i < 500; i += 1) seen.add(newId("step"));
  assert.equal(seen.size, 500);
});

test("a fixed clock always returns the same instant", () => {
  const at = fixedClock("2026-01-05T10:00:00Z");
  assert.equal(at().toISOString(), "2026-01-05T10:00:00.000Z");
  assert.equal(at().getTime(), at().getTime());
  assert.ok(systemClock() instanceof Date);
  assert.throws(() => fixedClock("вчера"), TypeError);
});

function fixture(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "lth-layers-"));
  for (const [path, text] of Object.entries(files)) {
    const full = join(dir, path);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, text);
  }
  return dir;
}

test("layer check passes on this repository", () => {
  const run = spawnSync(process.execPath, [script], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
});

test("layer check rejects a rule package reaching for the server", () => {
  const dir = fixture({
    "packages/domain/src/index.ts": "export const a = 1;\n",
    "packages/data/src/bad.ts": 'import { newId } from "@lth/domain";\nexport const b = newId;\n',
    "packages/domain/src/escape.ts": 'import { x } from "../../data/src/bad.ts";\nexport const y = x;\n',
  });
  const run = spawnSync(process.execPath, [script, dir], { encoding: "utf8" });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /импорт за пределы пакета/);
});

test("layer check allows an import along the allowed direction", () => {
  const dir = fixture({
    "packages/domain/src/index.ts": "export const a = 1;\n",
    "packages/data/src/ok.ts": 'import { a } from "@lth/domain";\nexport const b = a;\n',
  });
  const run = spawnSync(process.execPath, [script, dir], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
});
