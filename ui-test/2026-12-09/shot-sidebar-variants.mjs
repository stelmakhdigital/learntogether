import { readFileSync } from "node:fs";
import { chromium } from "playwright";
const css = readFileSync("/tmp/sb/variants.css", "utf8");
const base = process.argv[2] ?? "http://127.0.0.1:8789";
const b = await chromium.launch();
for (const v of ["base", "a", "b", "c"]) {
  const p = await b.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  await p.goto(base + "/#", { waitUntil: "networkidle" });
  await p.waitForTimeout(1000);
  // keep the sheet closed, drawer state as-is; sidebar is visible on home
  if (v !== "base") await p.addStyleTag({ content: css }).catch(() => {});
  await p.evaluate((vv) => { if (vv !== "base") document.documentElement.dataset.sb = vv; }, v);
  // open the drawer explicitly if collapsed
  await p.evaluate(() => {
    const s = document.querySelector(".sidebar");
    if (s && !s.classList.contains("sidebar-open")) s.classList.add("sidebar-open");
  });
  await p.waitForTimeout(400);
  await p.locator(".sidebar").screenshot({ path: `/tmp/sb/sb-${v}.png` });
  await p.close();
}
await b.close();
console.log("варианты сняты");
