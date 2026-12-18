import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";

const OUT = resolve("ui-test/2026-12-10b/shots");
mkdirSync(OUT, { recursive: true });
const BASE = "http://127.0.0.1:8789/";
const screens = [
  ["home", "#"],
  ["lesson", "#ses_1t8we5gzir0wu5dyqf9edgvg"],
  ["reviews", "#reviews"],
  ["chains", "#chains"],
  ["decks", "#decks"],
  ["settings", "#settings"],
];
const widths = [375, 768, 1440];
const b = await chromium.launch();
for (const [screen, hash] of screens) {
  for (const w of widths) {
    const p = await b.newPage({ viewport: { width: w, height: w === 1440 ? 900 : w === 768 ? 1024 : 812 } });
    await p.goto(BASE + hash, { waitUntil: "networkidle" });
    await p.evaluate(() => document.fonts.ready);
    await p.waitForTimeout(1200);
    const name = `v2-app-${screen}-${w}`;
    await p.screenshot({ path: `${OUT}/${name}.png` });
    console.log(name);
    await p.close();
  }
}
await b.close();
console.log("shots →", OUT);
