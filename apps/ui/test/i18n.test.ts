import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { dictionaryKeys, hasKey, keys, translate } from "../src/i18n.ts";

const GATE = fileURLToPath(new URL("../../../scripts/check-i18n.mjs", import.meta.url));

test("every key speaks both languages", () => {
  const all = keys();
  assert.ok(all.length > 0, "словарь не пуст");
  for (const key of all) {
    assert.ok(hasKey("ru", key), `ключ ${key} есть в ru`);
    assert.ok(hasKey("en", key), `ключ ${key} есть в en`);
  }
});

test("the two dictionaries hold the same key set, in both directions", () => {
  /* parity walked one way only: «every ru key exists in en». When an unclosed
     comment ate three keys out of the Russian dictionary, that direction still
     passed, and the answer button showed «?? lesson.answer.send» to a learner
     who then had every reason to believe the button was broken. */
  const ru = new Set(dictionaryKeys("ru"));
  const en = new Set(dictionaryKeys("en"));
  assert.ok(ru.size > 100 && en.size > 100, "оба словаря наполнены");
  const onlyEn = [...en].filter((key) => !ru.has(key));
  assert.deepEqual(onlyEn, [], "есть в en и пропали из ru");
  const onlyRu = [...ru].filter((key) => !en.has(key));
  assert.deepEqual(onlyRu, [], "есть в ru и пропали из en");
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

test("the gate reads a Windows checkout the same way as a Linux one", () => {
  // Windows CI spent its release job failing here: `join` gives backslashes, so
  // the dictionary stopped being exempt, and `.` refusing to match \r made the
  // `// …` stripper miss every Russian comment in the tree.
  const root = mkdtempSync(join(tmpdir(), "i18n-crlf-"));
  const src = join(root, "apps/demo/src");
  mkdirSync(src, { recursive: true });
  const crlf = (text: string): string => text.replaceAll("\n", "\r\n");
  writeFileSync(join(src, "i18n.ts"), crlf('export const ru = { greeting: "Привет" };\n'));
  writeFileSync(join(src, "shell.ts"), crlf(["// настройки читаются построчно — проза", "export const x = 1;", ""].join("\n")));
  assert.equal(spawnSync(process.execPath, [GATE], { cwd: root, encoding: "utf8" }).status, 0, "CRLF не меняет вердикта");

  writeFileSync(join(src, "Bad.ts"), crlf('export const bad = () => "строка на экране";\n'));
  const run = spawnSync(process.execPath, [GATE], { cwd: root, encoding: "utf8" });
  assert.equal(run.status, 1, "и не прячет настоящую экранную строку");
  assert.match(run.stdout + run.stderr, /Bad\.ts/);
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
