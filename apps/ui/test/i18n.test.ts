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

test("the gate watches lib too, and lets through comments and marked data", () => {
  const root = mkdtempSync(join(tmpdir(), "i18n-lib-"));
  const src = join(root, "apps/demo/src/lib");
  mkdirSync(src, { recursive: true });
  // чистые: комментарий, блок-комментарий через строки, помеченные данные
  writeFileSync(join(src, "Ok.ts"), [
    "// журнал повторений — это не экранная строка",
    "/* пусто / загрузка / ошибка / офлайн —",
    "   проза в блоке на две строки */",
    'export const LEDGER = "повторения"; // i18n-ignore',
    "export const ok = 1;",
    ""].join("\n"));
  // словарь из коробки не проверяется
  writeFileSync(join(src, "i18n.ts"), 'export const ru = { greeting: "Привет" };\n');
  // грязный: экранная строка в чистой функции
  writeFileSync(join(src, "feed.ts"), 'export const stop = () => "ход остановлен";\n');
  const run = spawnSync(process.execPath, [GATE], { cwd: root, encoding: "utf8" });
  const out = run.stdout + run.stderr;
  assert.equal(run.status, 1, "кириллица в lib обязана ронять гейт");
  assert.match(out, /feed\.ts/, "гейт назвал файл-виновника");
  assert.doesNotMatch(out, /Ok\.ts|i18n\.ts/, "комментарии, словарь и помеченные данные не считаются");
  rmSync(root, { recursive: true, force: true });
});
