// 03: capsule search — requests, counter, Enter=camera, hostile input.
import { open, BASE } from "./lib.mjs";
import { fileURLToPath } from "node:url";
const shotPath = (n) => fileURLToPath(new URL(`./shots/${n}.png`, import.meta.url));
const out = [];
const { browser, page, errors, net } = await open();
await page.goto(BASE + "/#graph", { waitUntil: "networkidle" });
await page.waitForTimeout(800);

const sel = 'input[aria-label="Поиск по узлам карты"]';
const has = await page.locator(sel).count();
out.push({ step: "input-found", count: has });

async function q(text) {
  const n0 = net.length;
  await page.fill(sel, text);
  await page.waitForTimeout(1200);
  const hits = await page.evaluate(() => document.querySelector(".capsule-hits")?.textContent.trim());
  const reqs = net.slice(n0).filter((n) => n.path.startsWith("/v1/search")).map((n) => `${n.method} ${decodeURIComponent(n.path)} → ${n.status}`);
  return { text, hits, reqs };
}
out.push(await q("а"));
out.push(await q("энтропия"));
out.push(await q("<script>alert(1)</script>"));
await page.screenshot({ path: shotPath("search-script") });
out.push(await q("' OR 1=1"));
out.push(await q(""));
// direct API comparison for the same word (UI must show server truth)
const api = await (await fetch(BASE.replace(":4200", ":8789") + "/v1/search?q=энтропия")).json();
out.push({ step: "api-direct", nodes: (api.nodes ?? api).length });
// limit 20: broad query
const broad = await (await fetch(BASE.replace(":4200", ":8789") + "/v1/search?q=и")).json();
out.push({ step: "api-limit", q: "и", nodes: (broad.nodes ?? broad).length });
await page.fill(sel, "и");
await page.waitForTimeout(1200);
out.push({ step: "ui-limit-counter", hits: await page.evaluate(() => document.querySelector(".capsule-hits")?.textContent.trim()) });

// Enter -> camera moves, surface unchanged
const clip = { x: 320, y: 0, width: 1100, height: 880 };
const a = await page.screenshot({ clip });
await page.keyboard.press("Enter");
await page.waitForTimeout(1200);
const b = await page.screenshot({ clip });
const after = await page.evaluate(() => ({ hash: location.hash, dlg: document.querySelectorAll('[role="dialog"]').length }));
out.push({ step: "enter-camera", moved: Buffer.compare(a, b) !== 0, after });
await page.screenshot({ path: shotPath("search-enter-camera") });
// Esc from search field
await page.keyboard.press("Escape");
await page.waitForTimeout(300);
out.push({ step: "esc-from-field", value: await page.inputValue(sel), hash: await page.evaluate(() => location.hash) });
console.log(JSON.stringify(out, null, 1));
console.log("ERRORS:", errors.join("\n"));
await browser.close();
