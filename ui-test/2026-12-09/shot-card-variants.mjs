import { readFileSync } from "node:fs";
import { chromium } from "playwright";
const css = readFileSync("/tmp/fc/variants.css", "utf8");
const b = await chromium.launch();
for (const v of ["base", "a", "b", "c"]) {
  const p = await b.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  await p.goto("http://127.0.0.1:8789/#ses_fkgvg4sdnsxz2sgl27he0x4k", { waitUntil: "networkidle" });
  await p.waitForTimeout(1200);
  await p.click(".sheet button:nth-child(3)"); // full state
  await p.waitForTimeout(400);
  if (v !== "base") {
    await p.addStyleTag({ content: css });
    await p.evaluate((vv) => { document.documentElement.dataset.fc = vv; }, v);
    await p.waitForTimeout(300);
  }
  await p.evaluate(() => { const m = document.querySelector(".lesson-main"); if (m) m.scrollTop = m.scrollHeight; });
  await p.waitForTimeout(300);
  await p.locator(".sheet").screenshot({ path: `/tmp/cards/c-${v}.png` });
  await p.close();
}
await b.close();
console.log("карточки сняты");
