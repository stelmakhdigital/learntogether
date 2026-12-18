import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";

const OUT = resolve("mockups/redesign-5/shots");
mkdirSync(OUT, { recursive: true });
const variants = ["v1", "v2", "v3", "v4", "v5"];
const widths = [375, 768, 1440];
const screens = [
  ["home", widths],
  ["boundary", [375]],
  ["lesson", [1440]],
  ["chains", [1440]],
  ["reviews", [1440]]
];
const b = await chromium.launch();
for (const v of variants) {
  for (const [screen, ws] of screens) {
    for (const w of ws) {
      const p = await b.newPage({ viewport: { width: w, height: 700 } });
      const url = `file://${resolve(`mockups/redesign-5/${v}.html`)}?shot=1#${screen}`;
      await p.goto(url, { waitUntil: "load" });
      await p.evaluate(() => document.fonts.ready); await p.waitForTimeout(120);
      const name = `${v}-${screen}-${w}`;
      await p.screenshot({ path: `${OUT}/${name}.png` });
      console.log(name);
      await p.close();
    }
  }
}
await b.close();
console.log("shots →", OUT);
