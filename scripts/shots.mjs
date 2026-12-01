// Design-review screenshots: every screen at the widths we care about.
// Usage: node scripts/shots.mjs <base-url-with-token> <out-dir> <lesson-id>
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";

const base = process.argv[2];
const out = process.argv[3];
const lessonId = process.argv[4];
mkdirSync(out, { recursive: true });

const browser = await chromium.launch();

async function shots(theme) {
  for (const width of [375, 768, 1440]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await page.addInitScript((t) => localStorage.setItem("lth.theme", t), theme);
    const suffix = theme === theme ? (theme === "dark-ink" ? "" : `-${theme}`) : "";
    // list
    await page.goto(`${base}`, { waitUntil: "networkidle" });
    await page.waitForTimeout(700);
    await page.screenshot({ path: `${out}/list-${width}${suffix}.png` });
    // lesson
    await page.goto(`${base}#${lessonId}`, { waitUntil: "networkidle" });
    await page.waitForTimeout(900);
    await page.screenshot({ path: `${out}/lesson-${width}${suffix}.png` });
    // graph with node panel opened via a real pick
    await page.goto(`${base}#graph`, { waitUntil: "networkidle" });
    await page.waitForTimeout(1200);
    const label = await page.$(".graph-labels span");
    if (label !== null) {
      const box = await label.boundingBox();
      if (box !== null) {
        await page.mouse.move(box.x + 60, box.y + 4);
        await page.mouse.down();
        await page.mouse.up();
        await page.waitForTimeout(900);
      }
    }
    await page.screenshot({ path: `${out}/graph-${width}${suffix}.png` });
    // reviews
    await page.goto(`${base}#reviews`, { waitUntil: "networkidle" });
    await page.waitForTimeout(800);
    await page.screenshot({ path: `${out}/reviews-${width}${suffix}.png` });
    // settings modal
    await page.goto(`${base}`, { waitUntil: "networkidle" });
    await page.waitForTimeout(500);
    const settings = await page.getByRole("button", { name: /Настройки|Settings/ }).first();
    if (await settings.count() > 0) {
      await settings.click();
      await page.waitForTimeout(600);
      await page.screenshot({ path: `${out}/settings-${width}${suffix}.png` });
    }
    await page.close();
  }
}

await shots("dark-ink");
await shots("light-paper");
await browser.close();
console.log("shots done:", out);
