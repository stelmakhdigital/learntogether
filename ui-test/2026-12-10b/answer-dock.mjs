// Пристегнутая панель ответа: открытый чек живёт в поле ввода, а не уезжает
// за край ленты. Нужен сервер на 8789 с уроком, где есть открытый чек:
//   make run   (база data/app.db)
//   node ui-test/2026-12-10b/answer-dock.mjs
import { chromium } from "playwright";

const t = (ms) => new Promise((r) => setTimeout(r, ms));
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
await p.goto("http://127.0.0.1:8789/#", { waitUntil: "commit" });
await t(2200);
await p.locator("[class*=queue]").getByText("Указатель", { exact: false }).first().click();
await t(2200);

const got = await p.evaluate(() => {
  const dock = document.querySelector(".answer-dock");
  const q = document.querySelector(".answer-dock .check-prompt");
  const submit = [...document.querySelectorAll(".answer-dock button")].find((el) =>
    /Отправить ответ|Send answer/.test(el.textContent ?? ""),
  );
  const r = (el) => (el === null ? null : el.getBoundingClientRect());
  return {
    док: dock !== null,
    вопрос_в_доке: q !== null,
    метка_в_ленте: document.querySelector(".check-docked") !== null,
    опций: document.querySelectorAll(".answer-dock .option").length,
    высота_дока: dock === null ? null : Math.round(r(dock).height),
    видно_целиком: q !== null && submit !== null && r(submit).bottom <= innerHeight + 1 && r(q).top >= 0,
    footer_composer_answer: document.querySelector(".composer-answer") !== null,
    line_жив: document.querySelector(".composer-line textarea") !== null,
    список_ленты_цел: [...document.querySelectorAll("ol.feed > *")].every((el) => el.tagName === "LI"),
  };
});
console.log(JSON.stringify(got, null, 1));

const fail = [];
for (const [key, want] of [
  ["док", true],
  ["вопрос_в_доке", true],
  ["метка_в_ленте", true],
  ["видно_целиком", true],
  ["footer_composer_answer", true],
  ["line_жив", true],
  ["список_ленты_цел", true],
]) {
  if (got[key] !== want) fail.push(`${key}: ждали ${want}, получили ${got[key]}`);
}
if (got.опций < 1) fail.push("в панели ответа нет ни одного варианта");
if (got.высота_дока !== null && got.высота_дока > 860) fail.push(`панель выше вьюпорта: ${got.высота_дока}px`);

await p.screenshot({ path: ".tmp/answer-dock.png" });
await b.close();

if (fail.length > 0) {
  console.log("ПАНЕЛЬ ОТВЕТА НЕ ПРИСТЕГНУТА\n- " + fail.join("\n- "));
  process.exit(1);
}
console.log("ПАНЕЛЬ ОТВЕТА ПРИСТЕГНУТА");
