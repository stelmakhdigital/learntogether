import { chromium } from "playwright";
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
for (const look of ["paper", "studio", "modern"]) {
  await p.goto("http://127.0.0.1:8789/#", { waitUntil: "networkidle" });
  await p.waitForTimeout(800);
  await p.evaluate((l) => { localStorage.setItem("lth.look", l); location.reload(); }, look);
  await p.waitForTimeout(1200);
  await p.goto("http://127.0.0.1:8789/#ses_fkgvg4sdnsxz2sgl27he0x4k", { waitUntil: "networkidle" });
  await p.waitForTimeout(1200);
  await p.screenshot({ path: `/tmp/world/look-${look}.png` });
}
await p.evaluate(() => { localStorage.setItem("lth.look", "console"); });
await b.close();
console.log("виды сняты");
