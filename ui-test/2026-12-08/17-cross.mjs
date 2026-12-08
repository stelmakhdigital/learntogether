// 17: cross pass — keyboard-only, axe on surfaces, widths, reduced motion, theme×surface console sweep.
import { open, BASE } from "./lib.mjs";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
const shot = (n) => fileURLToPath(new URL(`./shots/${n}.png`, import.meta.url));
const AXE = readFileSync(new URL("./axe.min.js", import.meta.url), "utf8");
const API = BASE.replace(":4200", ":8789");
const log = (o) => console.log(JSON.stringify(o));
const { browser, page } = await open();

// ---- 1. keyboard-only walk on #lessons
await page.goto(BASE + "/#lessons", { waitUntil: "networkidle" });
await page.waitForTimeout(800);
const walk = [];
let openedByKb = false;
for (let i = 0; i < 30 && !openedByKb; i++) {
  await page.keyboard.press("Tab");
  const cur = await page.evaluate(() => {
    const a = document.activeElement;
    const cs = getComputedStyle(a);
    const ring = (cs.outlineStyle !== "none" && Number.parseFloat(cs.outlineWidth) > 0) || cs.boxShadow !== "none";
    return {
      tag: a.tagName, cls: String(a.className).slice(0, 30), txt: (a.textContent || a.getAttribute("aria-label") || "").trim().slice(0, 30),
      ring, href: a.getAttribute("href") ?? "",
    };
  });
  walk.push(cur);
  if (cur.href.startsWith("#ses") || /lesson-row|session/.test(cur.cls)) {
    await page.keyboard.press("Enter");
    await page.waitForTimeout(700);
    openedByKb = await page.locator(".composer-row, .feed").first().isVisible().catch(() => false);
    if (openedByKb) log({ step: "kb-open", at: i + 1, cur });
    await page.keyboard.press("Escape");
    await page.waitForTimeout(400);
  }
}
const noRing = walk.filter((w) => !w.ring).map((w) => `${w.tag}.${w.cls}:${w.txt}`);
log({ step: "kb-walk", steps: walk.length, openedByKb, noRingCount: noRing.length, noRing: noRing.slice(0, 6), first10: walk.slice(0, 10).map((w) => `${w.tag}:${w.txt}`) });

// ---- 2. axe on all surfaces
const ses = await (await fetch(API + "/v1/sessions")).json();
const surfaces = [["graph", "/#graph"], ["lessons", "/#lessons"], ["reviews", "/#reviews"], ["decks", "/#decks"], ["settings", "/#settings"], ["lesson", "/#" + ses[0].id]];
for (const [name, url] of surfaces) {
  await page.goto(BASE + url, { waitUntil: "networkidle" });
  await page.waitForTimeout(900);
  await page.addScriptTag({ content: AXE });
  const res = await page.evaluate(async () => await window.axe.run(document, { resultTypes: ["violations"] }));
  log({ step: "axe-" + name, violations: res.violations.map((v) => `${v.impact}:${v.id}×${v.nodes.length}`) });
}

// ---- 3. widths
for (const w of [375, 768, 1440]) {
  await page.setViewportSize({ width: w, height: 900 });
  for (const [name, url] of [["graph", "/#graph"], ["lessons", "/#lessons"], ["lesson", "/#" + ses[0].id], ["settings", "/#settings"]]) {
    await page.goto(BASE + url, { waitUntil: "networkidle" });
    await page.waitForTimeout(700);
    const over = await page.evaluate(() => {
      const doc = document.documentElement;
      const wide = [...document.querySelectorAll("body *")].filter((el) => el.getBoundingClientRect().right > doc.clientWidth + 2).slice(0, 3).map((el) => `${el.tagName}.${String(el.className).slice(0, 20)}`);
      return { hOverflow: doc.scrollWidth > doc.clientWidth + 2, wide };
    });
    if (over.hOverflow || over.wide.length) log({ step: `width-${w}-${name}`, ...over });
  }
  await page.screenshot({ path: shot(`width-${w}-lessons`) });
}
await page.setViewportSize({ width: 1440, height: 900 });

// ---- 4. reduced motion
const ctx2 = await browser.newContext({ reducedMotion: "reduce" });
const p2 = await ctx2.newPage();
await p2.goto(BASE + "/#lessons", { waitUntil: "networkidle" });
await p2.waitForTimeout(800);
const dur = await p2.evaluate(() => {
  const els = [...document.querySelectorAll(".sheet, .drawer, .lesson-card, .feed > *")].slice(0, 8);
  return els.map((e) => getComputedStyle(e).transitionDuration + "/" + getComputedStyle(e).animationDuration);
});
log({ step: "reduced-motion", durations: dur });
await ctx2.close();

// ---- 5. theme × surface console sweep (fast)
const errs2 = [];
p2.on("console", (m) => m.type() === "error" && errs2.push(m.text().slice(0, 70)));
for (const th of ["light-paper", "high-contrast", "sepia"]) {
  await p2.evaluate((t) => { localStorage.setItem("lth.theme", t); }, th);
  for (const [name, url] of surfaces.slice(0, 5)) {
    await p2.goto(BASE + url, { waitUntil: "networkidle" });
    await p2.waitForTimeout(500);
  }
}
await p2.evaluate(() => localStorage.removeItem("lth.theme"));
log({ step: "theme-sweep", errors: [...new Set(errs2)].slice(0, 6) });
await browser.close();
