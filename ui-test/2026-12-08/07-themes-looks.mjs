// 07: themes (5 built-ins) + 08: looks (5 variants). Screenshots + token sanity.
import { open, BASE } from "./lib.mjs";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
const shotPath = (n) => fileURLToPath(new URL(`./shots/${n}.png`, import.meta.url));
const out = [];
const { browser, page, errors } = await open();

const THEMES = ["coal-paper", "dark-ink", "light-paper", "high-contrast", "sepia"];
await page.goto(BASE + "/", { waitUntil: "networkidle" });
await page.waitForTimeout(700);
const themeSel = page.locator("select").nth(1);
for (const th of THEMES) {
  await themeSel.selectOption(th);
  await page.waitForTimeout(900);
  const sanity = await page.evaluate(() => ({
    colorScheme: getComputedStyle(document.documentElement).colorScheme,
    bg: getComputedStyle(document.body).backgroundColor,
    ink: getComputedStyle(document.body).color,
    selectBg: getComputedStyle(document.querySelector("select")).backgroundColor,
    selectColor: getComputedStyle(document.querySelector("select")).color,
    stored: localStorage.getItem("lth.theme"),
  }));
  out.push({ step: "theme:" + th, sanity });
  await page.screenshot({ path: shotPath(`theme-${th}-root`) });
  await page.goto(BASE + "/#settings", { waitUntil: "networkidle" });
  await page.waitForTimeout(600);
  await page.screenshot({ path: shotPath(`theme-${th}-settings`) });
  await page.goto(BASE + "/", { waitUntil: "networkidle" });
  await page.waitForTimeout(500);
}
// ui-metrics per theme (official measurer)
for (const th of THEMES) {
  try {
    const r = execFileSync("node", ["../../scripts/ui-metrics.mjs", "http://127.0.0.1:4200", th], { encoding: "utf8", timeout: 90000 });
    out.push({ step: "metrics:" + th, r: r.trim().split("\n").slice(-6).join(" | ") });
  } catch (e) { out.push({ step: "metrics:" + th, error: String(e).slice(0, 300) }); }
}
// looks
for (const look of ["modern", "ref", "hybrid", "tight", "base"]) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const p = await ctx.newPage();
  await p.goto(BASE + "/?look=" + look, { waitUntil: "networkidle" });
  await p.waitForTimeout(900);
  const st = await p.evaluate(() => ({
    dataLook: document.documentElement.dataset["look"] ?? null,
    stored: localStorage.getItem("lth.look"),
    url: location.href,
  }));
  await p.screenshot({ path: shotPath(`look-${look}-map`) });
  await p.evaluate(() => { location.hash = "#lessons"; });
  await p.waitForTimeout(700);
  await p.screenshot({ path: shotPath(`look-${look}-lesson`) });
  await p.evaluate(() => { location.hash = "#settings"; });
  await p.waitForTimeout(700);
  await p.screenshot({ path: shotPath(`look-${look}-settings`) });
  out.push({ step: "look:" + look, st });
  await ctx.close();
}
console.log(JSON.stringify(out, null, 1));
console.log("ERRORS:", errors.join("\n"));
await browser.close();
