import { readFileSync } from "node:fs";
import { chromium } from "playwright";
const css = readFileSync("/tmp/rv/variants.css", "utf8");
const b = await chromium.launch();
for (const v of ["base", "a", "b", "c"]) {
  const p = await b.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  await p.goto("http://127.0.0.1:8789/#reviews", { waitUntil: "networkidle" });
  await p.waitForTimeout(1300);
  if (v !== "base") {
    await p.addStyleTag({ content: css });
    await p.evaluate((vv) => { document.documentElement.dataset.rv = vv; }, v);
    await p.waitForTimeout(300);
  }
  await p.locator(".review-card").screenshot({ path: `/tmp/rv/r-${v}.png` });
  await p.close();
}
await b.close();
console.log("повторения сняты");
