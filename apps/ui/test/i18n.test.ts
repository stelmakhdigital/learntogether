import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { hasKey, keys, translate } from "../src/i18n.ts";

const GATE = fileURLToPath(new URL("../../../scripts/check-i18n.mjs", import.meta.url));

test("every key speaks both languages", () => {
  const all = keys();
  assert.ok(all.length > 0, "словарь не пуст");
  for (const key of all) {
    assert.ok(hasKey("ru", key), `ключ ${key} есть в ru`);
    assert.ok(hasKey("en", key), `ключ ${key} есть в en`);
  }
});

test("a missing key is visible as missing, not silently in another language", () => {
  assert.match(translate("en", "нет-такого-ключа"), /^\?\? /);
});

test("the screen-string gate falls on text living inside a component", () => {
  const root = mkdtempSync(join(tmpdir(), "i18n-"));
  const src = join(root, "apps/demo/src");
  mkdirSync(src, { recursive: true });
  writeFileSync(join(src, "Bad.tsx"), "export const Bad = () => <p>Готово</p>;\n");
  const run = spawnSync(process.execPath, [GATE], { cwd: root, encoding: "utf8" });
  assert.equal(run.status, 1, "кириллица в tsx обязана ронять гейт");
  assert.match(run.stdout + run.stderr, /Bad\.tsx/);
  rmSync(root, { recursive: true, force: true });
});
