// 11b: node click via dot position, node drag -> single POST /positions, layout survives F5 (+DB), console noise count.
import { open, BASE } from "./lib.mjs";
import { fileURLToPath } from "node:url";
const shotPath = (n) => fileURLToPath(new URL(`./shots/${n}.png`, import.meta.url));
const API = BASE.replace(":4200", ":8789");
const out = [];
const { browser, page, errors, net } = await open();
await page.goto(BASE + "/#graph", { waitUntil: "networkidle" });
await page.waitForTimeout(2000);

// pick a label comfortably inside viewport
const target = await page.evaluate(() => {
  const spans = [...document.querySelectorAll(".graph-labels span")];
  const b = document.querySelector(".graph-canvas").getBoundingClientRect();
  for (const s of spans) {
    const r = s.getBoundingClientRect();
    const cx = r.x + r.width / 2;
    if (cx > b.x + 80 && cx < b.x + b.width - 80 && r.y > b.y + 60 && r.y < b.y + b.height - 120) {
      return { cx, top: r.y, title: s.textContent.slice(0, 30) };
    }
  }
  return null;
});
out.push({ step: "target", target });

// click dot just above the plate top-center
await page.mouse.click(target.cx, target.top - 6);
await page.waitForTimeout(900);
let panel = await page.locator(".node-panel").count();
out.push({ step: "dot-click-panel", panel, title: await page.locator(".node-panel h2,.node-panel-head").first().innerText().catch(() => null) });
if (!panel) {
  await page.mouse.click(target.cx, target.top - 12);
  await page.waitForTimeout(700);
  panel = await page.locator(".node-panel").count();
  out.push({ step: "dot-click-panel-2", panel });
}
await page.screenshot({ path: shotPath("graph-dot-click") });
if (panel) await page.keyboard.press("Escape").catch(() => {});

// drag the dot
const n0 = net.length;
await page.mouse.move(target.cx, target.top - 6);
await page.mouse.down();
for (let i = 1; i <= 12; i++) await page.mouse.move(target.cx + i * 8, target.top - 6 + i * 5);
await page.mouse.up();
await page.waitForTimeout(1500);
const posts = net.slice(n0).filter((n) => n.path.includes("positions"));
out.push({ step: "node-drag", posts: posts.length, codes: posts.map((p) => p.status) });
// positions persisted in API+DB
const layout = await fetch(API + "/v1/graph").then((r) => r.json());
out.push({ step: "graph-nodes-after", nodes: (layout.nodes ?? []).length });
// F5 persistence: label coords of the target
const coordOf = (title) => page.evaluate((t) => {
  const s = [...document.querySelectorAll(".graph-labels span")].find((x) => x.textContent.startsWith(t));
  if (!s) return null; const r = s.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y)];
}, title.slice(0, 10));
const c1 = await coordOf(target.title);
await page.reload({ waitUntil: "networkidle" });
await page.waitForTimeout(2000);
const c2 = await coordOf(target.title);
out.push({ step: "drag-f5", c1, c2, moved: JSON.stringify(c1) !== JSON.stringify(c2) ? "camera/layout changed post-reload (check DB)" : "same" });
// wheel console noise count
const noise0 = errors.length;
await page.mouse.move(700, 400);
for (let i = 0; i < 5; i++) await page.mouse.wheel(0, -120);
await page.waitForTimeout(700);
out.push({ step: "wheel-console-noise", newErrors: errors.length - noise0, sample: (errors.slice(noise0)[0] || "").slice(0, 80) });
console.log(JSON.stringify(out, null, 1));
console.log("ERRORS:", [...new Set(errors)].slice(0, 4).join("\n"));
await browser.close();
