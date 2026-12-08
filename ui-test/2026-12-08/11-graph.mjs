// 11: map — labels budget, zoom/pan, node panel (due format!), drag->layout, minimap, legend, adjacency list, resize.
import { open, BASE } from "./lib.mjs";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
const shotPath = (n) => fileURLToPath(new URL(`./shots/${n}.png`, import.meta.url));
const API = BASE.replace(":4200", ":8789");
const out = [];
const { browser, page, errors, net } = await open();

await page.goto(BASE + "/#graph", { waitUntil: "networkidle" });
await page.waitForTimeout(2000);
await page.locator(".map-notes > summary").click();
await page.waitForTimeout(300);
await page.locator(".graph-list > summary").click();
await page.waitForTimeout(300);

// labels budget at 1440x900 = 16
out.push({
  step: "labels",
  count: await page.locator(".graph-labels > *").count(),
  fontSizes: await page.evaluate(() => [...new Set([...document.querySelectorAll(".graph-labels *")].map((e) => getComputedStyle(e).fontSize))]),
  legend: await page.$$eval(".graph-legend .chip", (c) => c.map((x) => x.textContent.trim())),
  hint: await page.locator(".map-hint").innerText().catch(() => null),
});
await page.screenshot({ path: shotPath("graph-1440") });

// official measurer
try {
  const r = execFileSync("node", ["../../scripts/live-graph-check.mjs"], { encoding: "utf8", timeout: 90000 });
  out.push({ step: "live-graph-check", r: r.trim().split("\n").slice(-8).join(" | ") });
} catch (e) { out.push({ step: "live-graph-check", error: String(e).slice(0, 200) }); }

// zoom: wheel over canvas, label positions shift & bounded
const labelPos = () => page.evaluate(() => [...document.querySelectorAll(".graph-labels > *")].slice(0, 5).map((e) => { const r = e.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y)]; }));
const p0 = await labelPos();
const canvas = page.locator(".graph-canvas");
await page.mouse.move(800, 400);
for (let i = 0; i < 20; i++) await page.mouse.wheel(0, -120);
await page.waitForTimeout(600);
const pZoomIn = await labelPos();
for (let i = 0; i < 40; i++) await page.mouse.wheel(0, 120);
await page.waitForTimeout(600);
const pZoomOut = await labelPos();
for (let i = 0; i < 20; i++) await page.mouse.wheel(0, -120);
await page.waitForTimeout(600);
const pBack = await labelPos();
out.push({
  step: "zoom",
  inMoved: JSON.stringify(p0) !== JSON.stringify(pZoomIn),
  outMoved: JSON.stringify(pZoomIn) !== JSON.stringify(pZoomOut),
  someVisibleAfterOut: pZoomOut.filter(([x, y]) => x > 0 && x < 1440 && y > 0 && y < 900).length,
  backDiffers: JSON.stringify(p0) !== JSON.stringify(pBack),
});

// pan: drag on empty area
await page.mouse.move(1000, 200);
await page.mouse.down();
await page.mouse.move(700, 260, { steps: 8 });
await page.mouse.up();
await page.waitForTimeout(500);
const pPan = await labelPos();
out.push({ step: "pan", moved: JSON.stringify(pBack) !== JSON.stringify(pPan), posts: net.filter((n) => n.path.includes("positions")).length });

// adjacency list: rows, click -> node dock opens + camera centers, keyboard accessible
const rows = await page.locator(".graph-list button, .graph-list li").count();
await page.locator(".graph-list button").first().scrollIntoViewIfNeeded(); await page.locator(".graph-list button").first().click();
await page.waitForTimeout(900);
const panel = await page.evaluate(() => {
  const p = document.querySelector(".node-panel");
  if (!p) return null;
  return {
    kind: p.querySelector(".node-kind")?.textContent,
    title: p.querySelector("h3,.node-title")?.textContent?.slice(0, 40),
    text: p.innerText.slice(0, 400),
    closeLabel: p.querySelector("button[aria-label]")?.getAttribute("aria-label"),
  };
});
out.push({ step: "node-panel", rows, panel });
await page.screenshot({ path: shotPath("graph-node-panel") });
// due format check
const due = panel?.text.match(/срок[^·\n]*/i) || panel?.text.match(/\d{4}-\d{2}-\d{2}|\d{2}\.\d{2}\.\d{4}/);
out.push({ step: "due-format", sample: due ? due[0] : null });
// calibration line
out.push({ step: "calibration", has: panel ? /Brier|прав \d+ из \d+|нет данных/i.test(panel.text) : null });

// close panel: aria-label + focus returns
const closed = await page.evaluate(() => {
  const p = document.querySelector(".node-panel");
  const b = p && [...p.querySelectorAll("button")].find((x) => /закрыт/i.test(x.getAttribute("aria-label") || ""));
  if (b) { b.click(); return { found: true, label: b.getAttribute("aria-label") }; }
  return { found: false };
});
await page.waitForTimeout(500);
out.push({ step: "panel-close", closed, gone: !(await page.locator(".node-panel").count()), focus: await page.evaluate(() => document.activeElement?.textContent?.slice(0, 25)) });

// drag a node: find node pixel via a label position, drag from there
const lab = await page.evaluate(() => { const e = document.querySelector(".graph-labels > *"); const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; });
const posBefore = await (await fetch(API + "/v1/graph")).json();
await page.mouse.move(lab[0], lab[1] + 14); // just under the label = the node dot
await page.mouse.down();
await page.mouse.move(lab[0] + 80, lab[1] + 60, { steps: 10 });
await page.mouse.up();
await page.waitForTimeout(1200);
const posReqs = net.filter((n) => n.path.includes("positions"));
out.push({ step: "drag", posts: posReqs.length, tail: posReqs.slice(-1).map((n) => `${n.method} ${n.path} → ${n.status}`) });
// F5: positions survive — compare layout table via API? compare label coords after reload
const pPre = await labelPos();
await page.reload({ waitUntil: "networkidle" });
await page.waitForTimeout(1800);
const pPost = await labelPos();
out.push({ step: "drag-survives-f5", same: JSON.stringify(pPre) === JSON.stringify(pPost) });

// minimap: click corner moves camera
const mm = await page.locator(".graph-minimap").boundingBox();
if (mm) {
  const q0 = await labelPos();
  await page.mouse.click(mm.x + 5, mm.y + 5);
  await page.waitForTimeout(800);
  const q1 = await labelPos();
  out.push({ step: "minimap", moved: JSON.stringify(q0) !== JSON.stringify(q1) });
} else out.push({ step: "minimap", moved: null });

// resize 375 <-> 1920
await page.setViewportSize({ width: 375, height: 812 });
await page.waitForTimeout(900);
out.push({ step: "resize-375", canvasW: await page.evaluate(() => document.querySelector(".graph-canvas")?.width), docScrollX: await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), errors: errors.length });
await page.screenshot({ path: shotPath("graph-375") });
await page.setViewportSize({ width: 1920, height: 1080 });
await page.waitForTimeout(900);
out.push({ step: "resize-1920", canvasW: await page.evaluate(() => document.querySelector(".graph-canvas")?.width), errors: errors.length });

// graph?limit= & error state: bad limit via API
const lim = await fetch(API + "/v1/graph?limit=1").then((r) => r.json());
out.push({ step: "api-limit-1", nodes: (lim.nodes ?? []).length });
console.log(JSON.stringify(out, null, 1));
console.log("ERRORS:", errors.join("\n"));
await browser.close();
