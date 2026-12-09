import { readFileSync } from "node:fs";
import { chromium } from "playwright";
const css = readFileSync("/tmp/tp/variants.css", "utf8");
const b = await chromium.launch();
for (const v of ["base", "a", "b", "c"]) {
  const p = await b.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  await p.goto("http://127.0.0.1:8789/#", { waitUntil: "networkidle" });
  await p.waitForTimeout(900);
  await p.click(".graph-gear");
  await p.waitForTimeout(400);
  if (v !== "base") {
    await p.addStyleTag({ content: css });
    await p.evaluate((vv) => {
      document.documentElement.dataset.tp = vv;
      const t = document.querySelector(".graph-tune");
      t.style.maxHeight = "none";
      if (vv === "c") {
        const bar = document.createElement("div");
        bar.className = "tp-presets";
        for (const [label, on] of [["ОБЫЧНО", true], ["ГУСТО", false], ["РЕДКО", false]]) {
          const btn = document.createElement("button");
          btn.className = on ? "tp-preset tp-preset-on" : "tp-preset";
          btn.textContent = label;
          bar.append(btn);
        }
        t.prepend(bar);
      }
    }, v);
    await p.waitForTimeout(300);
  }
  await p.locator(".graph-tune").screenshot({ path: `/tmp/panels/p-${v}.png` });
  await p.close();
}
await b.close();
console.log("панели сняты");
