import { readFileSync } from "node:fs";
import { chromium } from "playwright";
const css = readFileSync("/tmp/sh/variants.css", "utf8");
const b = await chromium.launch();
for (const v of ["base", "a", "b", "c"]) {
  const p = await b.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  await p.goto("http://127.0.0.1:8789/#ses_scjn3a2e3d9sch5sgaak1vg3", { waitUntil: "networkidle" });
  await p.waitForTimeout(1200);
  await p.click(".sheet button:nth-child(3)");
  await p.waitForTimeout(400);
  if (v !== "base") {
    await p.addStyleTag({ content: css });
    await p.evaluate((vv) => {
      document.documentElement.dataset.sh = vv;
      if (vv === "a") {
        const btns = [...document.querySelectorAll(".sheet-head .seg button")];
        const on = btns.find((x) => x.getAttribute("aria-pressed") === "true") ?? btns[btns.length - 1];
        on?.classList.add("sheet-cycle");
      }
    }, v);
    await p.waitForTimeout(300);
  }
  await p.screenshot({ path: `/tmp/sh/sh-${v}.png`, clip: { x: 0, y: 0, width: 1440, height: 430 } });
  await p.close();
}
await b.close();
console.log("шапки сняты");
