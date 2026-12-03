/**
 * Снимки концептов для сравнения: node concepts/shoot.mjs [файл...]
 * Каждому хэш-маршруту — кадр 1440x900 в concepts/shots/. Без файла — всем трём.
 */
import { mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";

const ROUTES = ["list", "lesson", "practice", "graph", "reviews", "decks", "settings"];
const dir = "concepts/shots";
mkdirSync(dir, { recursive: true });

const files = process.argv.length > 2 ? process.argv.slice(2) : readdirSync("concepts").filter((f) => /^[abc]-.*\.html$/.test(f));
const { chromium } = await import("playwright");
const browser = await chromium.launch({ args: ["--no-sandbox"] });
for (const file of files) {
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 100)));
  for (const route of ROUTES) {
    await page.goto(`file://${join(process.cwd(), "concepts", file)}#${route}`, { waitUntil: "load" });
    await page.waitForTimeout(450);
    const shot = `${dir}/${file.replace(/\.html$/, "")}-${route}.png`;
    await page.screenshot({ path: shot });
  }
  console.log(`${file}: ${ROUTES.length} кадров${errors.length ? " · ошибки: " + errors.join(" | ") : ""}`);
  await page.close();
}
await browser.close();
