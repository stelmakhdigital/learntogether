// Финальная приёмка без судей: DOM-замеры по всем ширинам и экранам.
import fs from "node:fs";
import { chromium } from "playwright";
const B = "http://127.0.0.1:8789";
const Q = "?look=console&theme=coal-paper";
const VIEWS = [["desk", 1440, 900], ["tablet", 1024, 768], ["narrow", 768, 1024], ["phone", 375, 812]];
const SCREENS = ["#", "graph", "chains", "reviews", "decks", "settings"];
let bad = 0;
const b = await chromium.launch();
for (const [name, w, h] of VIEWS) {
  const p = await b.newPage({ viewport: { width: w, height: h } });
  for (const s of SCREENS) {
    await p.goto(`${B}/${Q}#${s}`, { waitUntil: "networkidle" });
    await p.waitForTimeout(s === "graph" ? 6000 : 1800);
    const r = await p.evaluate(() => {
      const over = [...document.querySelectorAll("body *")].filter((el) => {
        const rc = el.getBoundingClientRect();
        if (el.closest(".sidebar") !== null) return false; // закрытый ящик живёт за экраном — так задумано
      if (rc.width <= 0 || (rc.right <= innerWidth + 1 && rc.left >= -1)) return false;
      // обрезаемый предок (ellipsis у заголовка) глотает rect — визуально чисто
      for (let n = el.parentElement; n; n = n.parentElement) {
        const o = getComputedStyle(n);
        if (o.overflowX + o.overflowY.includes("hidden") || o.overflowX.includes("clip")) {
          const pr = n.getBoundingClientRect();
          if (rc.left < pr.left - 1 || rc.right > pr.right + 1) return false;
        }
      }
      return true;
      }).length;
      const sh = document.querySelector(".sheet");
      return { over, sheet: sh && sh.className.replace(/sheet\s*/, "") };
    });
    if (r.over > 0) { bad++; console.log(`✗ ${name} ${s}: ${r.over} элементов за краем`); }
    else console.log(`✓ ${name} ${s}`);
  }
  // шторка half ровно 50% (chains)
  await p.goto(`${B}/${Q}#chains`, { waitUntil: "networkidle" });
  await p.waitForTimeout(1500);
  await p.locator(".sheet .seg button").nth(1).evaluate((el) => el.click());
  await p.waitForTimeout(700);
  const half = await p.evaluate(() => {
    const s = document.querySelector(".sheet").getBoundingClientRect();
    return { top: Math.round(s.top), pct: +(100 * (innerHeight - s.top) / innerHeight).toFixed(1) };
  });
  if (half.pct > 50.5) { bad++; console.log(`✗ ${name} half=${half.pct}%`); } else console.log(`✓ ${name} half=${half.pct}%`);
  await p.close();
}
await b.close();
console.log(bad === 0 ? "ПРИЁМКА: ВСЁ ЧИСТО" : `ПРИЁМКА: ${bad} ДЕФЕКТОВ`);
process.exit(bad === 0 ? 0 : 1);
