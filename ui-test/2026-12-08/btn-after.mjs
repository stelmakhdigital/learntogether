import { chromium } from "playwright";
const B = "http://127.0.0.1:4200";
const shot = (n) => `/home/arka/CODE/learntogether/ui-test/2026-12-08/shots/after-${n}.png`;
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
await p.goto(B, { waitUntil: "networkidle" });
await p.screenshot({ path: shot("root") });
await p.locator(".rail-action", { hasText: "Урок" }).click();
await p.waitForTimeout(900);
await p.screenshot({ path: shot("lesson-new") });
// hover-тест на обычной кнопке листа: фон не должен становиться прозрачным
const seg = p.locator(".seg button").first();
await seg.hover(); await p.waitForTimeout(220);
console.log("seg hover bg:", await seg.evaluate((e) => getComputedStyle(e).backgroundColor));
// settings
await p.goto(B + "/#settings", { waitUntil: "networkidle" });
await p.waitForTimeout(600);
await p.screenshot({ path: shot("settings") });
const btn = p.locator(".preset-actions button").first();
const rest = await btn.evaluate((e) => [getComputedStyle(e).backgroundColor, getComputedStyle(e).minHeight]);
await btn.hover(); await p.waitForTimeout(220);
const hov = await btn.evaluate((e) => getComputedStyle(e).backgroundColor);
console.log("ghost Проверить: rest", rest, "hover", hov);
const rem = p.locator(".preset-actions .btn-danger").first();
console.log("Удалить color:", await rem.evaluate((e) => getComputedStyle(e).color), "bg:", await rem.evaluate((e) => getComputedStyle(e).backgroundColor));
// focus-ринг с клавиатуры на вкладке
await p.keyboard.press("Tab"); await p.keyboard.press("Tab");
const ring = await p.evaluate(() => { const a = document.activeElement; const c = getComputedStyle(a); return [a.className.slice(0,22), c.boxShadow.slice(0,60), c.outlineStyle]; });
console.log("focus:", ring);
await p.screenshot({ path: shot("settings-focus") });
// светлая тема тоже глянуть
await p.evaluate(() => { document.documentElement.dataset.theme = "light-paper"; });
await p.waitForTimeout(400);
await p.screenshot({ path: shot("settings-light") });
await b.close();
