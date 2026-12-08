// 04: Sheet — states, heights, Esc semantics, dim, focus return, 375px, reduced motion, camera survive.
import { open, BASE } from "./lib.mjs";
import { fileURLToPath } from "node:url";
const shotPath = (n) => fileURLToPath(new URL(`./shots/${n}.png`, import.meta.url));
const out = [];
const { browser, page, errors } = await open();

const dims = async () => page.evaluate(() => {
  const s = document.querySelector(".sheet");
  if (!s) return null;
  const r = s.getBoundingClientRect();
  const body = s.querySelector(".sheet-body");
  const map = document.querySelector(".map-home") || document.querySelector("main");
  return {
    cls: s.className, height: Math.round(r.height), vh: Math.round((r.height / innerHeight) * 100),
    ariaLabel: s.getAttribute("aria-label"), ariaModal: s.getAttribute("aria-modal"),
    labelVisible: !!s.querySelector(".sheet-title")?.offsetParent,
    grabberHidden: s.querySelector(".grabber")?.getAttribute("aria-hidden"),
    seg: [...s.querySelectorAll(".seg button")].map((b) => ({ l: b.getAttribute("aria-label"), p: b.getAttribute("aria-pressed") })),
    mapFilter: map ? getComputedStyle(map).filter || getComputedStyle(map).opacity : null,
    mapOpacity: map ? getComputedStyle(map).opacity : null,
    bodyScrollable: body ? body.scrollHeight > body.clientHeight : null,
    docScrollX: document.documentElement.scrollWidth > window.innerWidth,
    docScrollY: document.documentElement.scrollHeight > window.innerHeight,
  };
});

await page.goto(BASE + "/#lessons", { waitUntil: "networkidle" });
await page.waitForTimeout(800);
out.push({ step: "lessons-open", d: await dims() });

// states via segment
for (const [label, want] of [["↓", "peek"], ["↑", "full"], ["▣", "half"]]) {
  await page.locator(`.seg button[aria-label="${label === "↓" ? "Свернуть в щель" : label === "↑" ? "Развернуть лист" : "Половина листа"}"]`).first().click().catch(async () => {
    // labels may differ: click by glyph
    await page.locator(".seg button").filter({ hasText: label }).first().click();
  });
  await page.waitForTimeout(500);
  const d = await dims();
  out.push({ step: `seg-${want}`, d });
}
await page.screenshot({ path: shotPath("sheet-half") });

// ArrowUp/Down change states and do NOT close
await page.locator("canvas").click({ position: { x: 600, y: 100 } }).catch(() => {});
await page.keyboard.press("ArrowUp");
await page.waitForTimeout(400);
const up1 = await dims();
await page.keyboard.press("ArrowUp");
await page.waitForTimeout(400);
const up2 = await dims();
await page.keyboard.press("ArrowDown");
await page.waitForTimeout(400);
const dn1 = await dims();
out.push({ step: "arrows", up1: up1?.cls, up2: up2?.cls, dn1: dn1?.cls, closed: up2 === null });

// Esc in a dirty field keeps draft and sheet; Esc on clean closes
const ta = page.locator(".sheet textarea").first();
if (await ta.count()) {
  await ta.click();
  await ta.fill("zz-qa-черновик для проверки esc");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(400);
  out.push({
    step: "esc-dirty", sheetStillOpen: !!(await dims()),
    draft: await ta.inputValue().catch(() => null),
    focusOutside: await page.evaluate(() => !document.querySelector(".sheet textarea")?.contains(document.activeElement) && document.activeElement?.tagName),
  });
  await page.screenshot({ path: shotPath("sheet-esc-dirty") });
  await page.keyboard.press("Escape"); // focus no longer in field -> closes
  await page.waitForTimeout(500);
  out.push({ step: "esc-again", closed: (await dims()) === null });
}
// reopen, Esc on clean -> closes immediately
await page.goto(BASE + "/#lessons", { waitUntil: "networkidle" });
await page.waitForTimeout(600);
await page.locator(".sheet").click();
await page.keyboard.press("Escape");
await page.waitForTimeout(500);
out.push({ step: "esc-clean-closes", closed: (await dims()) === null });

// focus return: opener = «+ Урок» in drawer
await page.goto(BASE + "/", { waitUntil: "networkidle" });
await page.waitForTimeout(700);
const opener = page.locator('button', { hasText: "Урок" }).first();
const openerText = await opener.evaluate((e) => e.className + "|" + e.textContent.trim());
await opener.click();
await page.waitForTimeout(500);
await page.locator(".sheet").focus();
await page.keyboard.press("Escape");
await page.waitForTimeout(500);
const returned = await page.evaluate(() => ({ tag: document.activeElement?.tagName, cls: document.activeElement?.className, text: document.activeElement?.textContent?.trim() }));
out.push({ step: "focus-return", openerText, returned });

// click on map while sheet open does not close it
await page.goto(BASE + "/#lessons", { waitUntil: "networkidle" });
await page.waitForTimeout(600);
await page.mouse.click(900, 120); // over the map area above the sheet
await page.waitForTimeout(400);
out.push({ step: "map-click-keeps-sheet", open: !!(await dims()) });

// dim value while sheet open
out.push({ step: "dim", d: await dims() });

// camera survives sheet open/close (bit compare of map clip with drawer closed)
await page.goto(BASE + "/#graph", { waitUntil: "networkidle" });
await page.waitForTimeout(1200);
const clip = { x: 320, y: 0, width: 1100, height: 460 }; // above future sheet top (52vh=468)
const cam0 = await page.screenshot({ clip });
await page.evaluate(() => { location.hash = "#lessons"; });
await page.waitForTimeout(900);
await page.evaluate(() => { location.hash = "#graph"; });
await page.waitForTimeout(1200);
const cam1 = await page.screenshot({ clip });
out.push({ step: "camera-after-sheet", identical: Buffer.compare(cam0, cam1) === 0 });

// 375px: sheet 88vh, no horizontal scroll
await page.setViewportSize({ width: 375, height: 812 });
await page.evaluate(() => { location.hash = "#lessons"; });
await page.waitForTimeout(900);
const m = await page.evaluate(() => {
  const s = document.querySelector(".sheet");
  return s ? { h: Math.round(s.getBoundingClientRect().height), vh: Math.round((s.getBoundingClientRect().height / innerHeight) * 100), scrollX: document.documentElement.scrollWidth > innerWidth } : null;
});
out.push({ step: "sheet-375", m });
await page.screenshot({ path: shotPath("sheet-375") });

console.log(JSON.stringify(out, null, 1));
console.log("ERRORS:", errors.join("\n"));
await browser.close();
