// Замер экрана настроек: что где жмётся, что режется, что влезает.
// Запуск: node ui-test/2026-12-10b/settings-shots.mjs  (нужен сервер на 8789)
import { chromium } from "playwright";

const t = (ms) => new Promise((r) => setTimeout(r, ms));
const b = await chromium.launch();
const out = [];

for (const [w, h, zoom] of [[1440, 900, 1], [1280, 800, 1], [1440, 900, 1.5]]) {
  const p = await b.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 2 });
  if (zoom !== 1) await p.addStyleTag({ content: `html{zoom:${zoom}}` }).catch(() => {});
  await p.goto("http://127.0.0.1:8789/#", { waitUntil: "commit" });
  await t(2500);
  await p.getByRole("button", { name: "Настройки" }).first().click();
  await t(600);
  const m = await p.evaluate(() => {
    const nav = document.querySelector(".settings-nav");
    const pane = document.querySelector(".settings-pane");
    const tabs = [...document.querySelectorAll(".settings-tab")];
    const box = (el) => (el ? el.getBoundingClientRect() : null);
    const navBox = box(nav);
    const paneBox = box(pane);
    const slider = document.querySelector(".settings-pane input[type=range]");
    const rows = [...document.querySelectorAll(".settings-pane section, .settings-pane .field, .settings-pane label")].slice(0, 6).map((el) => {
      const r = el.getBoundingClientRect();
      return { cls: el.className?.toString().split(" ")[0] ?? el.tagName, w: Math.round(r.width), h: Math.round(r.height) };
    });
    return {
      docHeight: document.documentElement.scrollHeight,
      winHeight: innerHeight,
      nav: navBox && { w: Math.round(navBox.width), h: Math.round(navBox.height) },
      pane: paneBox && { w: Math.round(paneBox.width), h: Math.round(paneBox.height) },
      tabsWrap: tabs.length > 1 ? Math.round(box(tabs[1]).top) !== Math.round(box(tabs[0]).top) : false,
      tabMinH: Math.min(...tabs.map((el) => Math.round(box(el).height))),
      tabFont: tabs.length ? getComputedStyle(tabs[0]).fontSize : null,
      firstRows: rows,
      sliderW: slider ? Math.round(box(slider).width) : null,
      clipped: tabs.filter((el) => { const r = el.getBoundingClientRect(); return r.right > innerWidth + 1 || r.bottom > innerHeight + 1; }).length,
      scrollX: document.documentElement.scrollWidth > innerWidth + 1,
    };
  });
  out.push({ w, h, zoom, ...m });
  await p.screenshot({ path: `.tmp/set-${w}${zoom !== 1 ? "z" + zoom : ""}.png`, clip: { x: 0, y: 0, width: w, height: Math.min(h, 900) } });
  // панель с ползунком (Внешний вид)
  const appearance = p.getByRole("button", { name: /Внешний|Вид/ }).first();
  if (await appearance.count()) {
    await appearance.click();
    await t(400);
    await p.screenshot({ path: `.tmp/set-appearance-${w}${zoom !== 1 ? "z" + zoom : ""}.png`, clip: { x: 0, y: 0, width: w, height: Math.min(h, 900) } });
  }
  await p.close();
}
await b.close();
console.log(JSON.stringify(out, null, 1));
