import { chromium } from "playwright";
const BASE = "http://127.0.0.1:4200";
const b = await chromium.launch();
const page = await b.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto(BASE + "/#", { waitUntil: "networkidle" });
await page.waitForTimeout(2200);
const dump = () => page.evaluate(() => { const g = window.__lthGraphDebug; return { nodes: g.nodes.current.map((n) => ({ id: n.id, x: n.x, y: n.y })), t: [g.transform.current.x, g.transform.current.y, g.transform.current.k] }; });
async function settle() { let prev = await dump(); for (let i = 0; i < 20; i++) { await page.waitForTimeout(400); const now = await dump(); if (prev.nodes.every((n, j) => Math.hypot(n.x - now.nodes[j].x, n.y - now.nodes[j].y) < 0.6)) return now; prev = now; } return prev; }
const rect = await (await page.$(".graph-canvas")).boundingBox();
const toScreen = (t, n) => [rect.x + t[0] + n.x * t[2], rect.y + t[1] + n.y * t[2]];
// как в тесте: сначала драг
await page.waitForTimeout(1200);
const bs = await dump();
const victim = bs.nodes.reduce((best, n) => (n.x > best.x ? n : best), bs.nodes[0]);
const [sx, sy] = toScreen(bs.t, victim);
await page.mouse.move(sx, sy);
await page.mouse.down();
await page.mouse.move(sx - 60, sy + 20, { steps: 6 });
await page.mouse.move(sx - 120, sy + 30, { steps: 6 });
await page.mouse.up();
await page.waitForTimeout(900);
// затем клик
const d2 = await settle();
const target = d2.nodes.find(n => n.id === "node_grad") ?? d2.nodes[0];
const [nx, ny] = toScreen(d2.t, target);
console.log("click at", Math.round(nx), Math.round(ny), "over:", await page.evaluate(([x,y]) => (document.elementFromPoint(x,y)||{}).className?.toString?.(), [nx, ny]));
await page.mouse.click(nx, ny);
await page.waitForTimeout(800);
console.log("panels:", await page.evaluate(() => document.querySelectorAll(".node-panel").length));
await page.screenshot({ path: "/tmp/gl-debug.png" });
await b.close();
