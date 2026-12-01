import test from "node:test";
import assert from "node:assert/strict";
import { format, KEYS, LANGUAGES, NATIVE_NAMES, readLanguage, saveLanguage, translate } from "../src/i18n.ts";

function fakeStorage(start: Record<string, string> = {}): Pick<Storage, "getItem" | "setItem"> {
  const map = new Map(Object.entries(start));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

test("every key answers in both languages", () => {
  assert.ok(KEYS.length > 10);
  for (const key of KEYS) {
    for (const language of LANGUAGES) {
      assert.notEqual(translate(language, key), key, `${language}: ключ ${key} не переведён`);
    }
  }
});

test("english strings are actually english", () => {
  for (const key of KEYS) {
    if (NATIVE_NAMES.includes(key)) continue;
    const english = translate("en", key);
    assert.doesNotMatch(english, /[а-яёА-ЯЁ]/, `в английском осталось ${key}: ${english}`);
  }
});

test("placeholders are filled, and a missing value stays visible instead of vanishing", () => {
  assert.equal(format("{model} на {endpoint}", { model: "qwen", endpoint: "http://x" }), "qwen на http://x");
  assert.equal(format("Уроков: {count}", { count: 0 }), "Уроков: 0");
  assert.equal(format("Уроков: {count} из {total}", { count: 3 }), "Уроков: 3 из {total}");
  assert.equal(translate("ru", "lessons.count"), "Уроков: {count}");
});

test("an unknown key is returned as itself so the bug is visible", () => {
  assert.equal(translate("ru", "нет.такого.ключа" as (typeof KEYS)[number]), "нет.такого.ключа");
});

test("every lesson phase has its turnline word in both dictionaries", async () => {
  // The phase union lives in domain; the screen consumes it as
  // `turnline.wait.<phase>`. A parity test cannot see a missing phase key —
  // both dictionaries are equally silent — so the consumption is pinned here.
  const { readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const source = readFileSync(fileURLToPath(new URL("../../../packages/domain/src/method.ts", import.meta.url)), "utf8");
  const list = /PHASES = \[([^\]]+)\]/.exec(source)?.[1] ?? "";
  const phases = [...list.matchAll(/"([^"]+)"/g)].map((match) => match[1]!);
  assert.ok(phases.length >= 6, `не прочитал union фаз из domain/method.ts: ${JSON.stringify(phases)}`);
  for (const phase of phases) {
    for (const language of LANGUAGES) {
      const key = `turnline.wait.${phase}` as (typeof KEYS)[number];
      assert.notEqual(translate(language, key), key, `${language}: фаза «${phase}» без слова в строке хода`);
    }
  }
});

test("language is remembered, and nonsense falls back to russian", () => {
  assert.equal(readLanguage(undefined), "ru");
  assert.equal(readLanguage(fakeStorage()), "ru");
  assert.equal(readLanguage(fakeStorage({ "lth.language": "en" })), "en");
  assert.equal(readLanguage(fakeStorage({ "lth.language": "китайский" })), "ru");

  const storage = fakeStorage();
  saveLanguage(storage, "en");
  assert.equal(readLanguage(storage), "en");
});

test("the lesson screen keeps no screen strings inside the component", async () => {
  const { readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  for (const name of [
    "../src/Lesson.tsx",
    "../src/feed.ts",
    "../src/api.ts",
    "../src/App.tsx",
    "../src/main.tsx",
    "../src/Check.tsx",
  ]) {
    const source = readFileSync(fileURLToPath(new URL(name, import.meta.url)), "utf8");
    assert.doesNotMatch(source, /[\u0400-\u04FF]/, `${name}: экранная строка живёт в компоненте, а не в i18n.ts`);
  }
});
