import { chromium } from "playwright";
const b = await chromium.launch();
const m = await b.newPage({ viewport: { width: 1440, height: 900 } });
await m.goto("http://127.0.0.1:8789/#", { waitUntil: "networkidle" });
await m.waitForTimeout(1200);
console.log(await m.evaluate(() => {
  const btn = document.querySelector(".home-composer-chips .model-menu > button");
  const cs = getComputedStyle(btn);
  return JSON.stringify({ bg: cs.backgroundColor, color: cs.color, border: cs.border, padding: cs.padding, font: cs.fontFamily });
}));
await b.close();
