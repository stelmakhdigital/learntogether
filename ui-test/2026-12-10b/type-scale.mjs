// Лесенка кеглей и нижняя граница читаемости. Нужен сервер на 8789.
//   node ui-test/2026-12-10b/type-scale.mjs [текст урока в очереди]
import { chromium } from "playwright";

const t = (ms) => new Promise((r) => setTimeout(r, ms));
const want = process.argv[2] ?? "Указатель";
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
await p.goto("http://127.0.0.1:8789/#", { waitUntil: "commit" });
await t(2200);
await p.locator("[class*=queue]").getByText(want, { exact: false }).first().click();
await t(1800);
const got = await p.evaluate(() => {
  const leaf = [...document.querySelectorAll("body *")].filter((e) => e.textContent.trim() && !e.children.length);
  const feed = leaf.filter((e) => e.closest("ol.feed"));
  const small = leaf.filter((e) => {
    const r = e.getBoundingClientRect();
    return parseFloat(getComputedStyle(e).fontSize) < 12 && r.width > 0 && r.top < innerHeight;
  });
  const say = document.querySelector(".say-teacher");
  return {
    кеглей_в_ленте: new Set(feed.map((e) => getComputedStyle(e).fontSize)).size,
    мельче_12: small.length,
    где: [...new Set(small.map((e) => `${e.className?.toString().split(" ")[0] || e.tagName}@${getComputedStyle(e).fontSize}px`))].slice(0, 8),
    объяснение: say ? `${getComputedStyle(say).fontSize} ${getComputedStyle(say).fontFamily.split(",")[0]}` : null,
    скролл_x: document.documentElement.scrollWidth > innerWidth + 1,
  };
});
console.log(JSON.stringify(got, null, 1));
await b.close();
const fail = [];
if (got.мельче_12 > 0) fail.push(`${got.мельче_12} узлов мельче 12px: ${got.где.join(", ")}`);
if (got.скролл_x) fail.push("появился горизонтальный скролл");
if (got.кеглей_в_ленте > 6) fail.push(`в ленте ${got.кеглей_в_ленте} кеглей — лесенка расползлась`);
console.log(fail.length ? `ЛЕСЕНКА РАСПОЛЗЛАСЬ\n- ${fail.join("\n- ")}` : "ЛЕСЕНКА В ПОРЯДКЕ");
if (fail.length) process.exit(1);
