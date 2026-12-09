import { readFileSync } from "node:fs";
import { chromium } from "playwright";
const css = readFileSync("/tmp/cp/variants.css", "utf8");
const b = await chromium.launch();
const shots = [
  { v: "base", focus: false, rec: false },
  { v: "a", focus: false, rec: true },
  { v: "b", focus: false, rec: true },
  { v: "c", focus: true, rec: true },
];
for (const s of shots) {
  const p = await b.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  await p.goto("http://127.0.0.1:8789/#", { waitUntil: "networkidle" });
  await p.waitForTimeout(900);
  await p.evaluate(() => {
    const send = document.querySelector(".home-composer-row .icon-btn");
    const mic = document.createElement("button");
    mic.className = "cp-mock-mic";
    mic.textContent = "●";
    mic.setAttribute("aria-label", "Диктовка");
    send.before(mic);
  });
  if (s.v !== "base") {
    await p.addStyleTag({ content: css });
    await p.evaluate((v) => { document.documentElement.dataset.cp = v; }, s.v);
  }
  if (s.rec) await p.evaluate(() => {
    const mic = document.querySelector(".cp-mock-mic");
    mic.setAttribute("aria-pressed", "true");
    mic.style.color = mic.style.color;
  });
  if (s.focus) await p.focus(".home-composer-row input");
  await p.waitForTimeout(450);
  await p.screenshot({ path: `/tmp/cp/cp-${s.v}.png`, clip: { x: 270, y: 500, width: 1170, height: 400 } });
  await p.close();
}
await b.close();
console.log("строки ввода сняты");
