// 02: drawer (sidebar) + capsule search: toggles, aria, filters, badges, rename/delete.
import { open, probe, BASE } from "./lib.mjs";
import { fileURLToPath } from "node:url";
const shotPath = (n) => fileURLToPath(new URL(`./shots/${n}.png`, import.meta.url));
const out = [];
const { browser, page, errors, net } = await open();

async function state() {
  return await page.evaluate(() => {
    const drawer = document.querySelector(".drawer, aside, .rail");
    const r = drawer?.getBoundingClientRect();
    const menu = document.querySelector(".capsule-menu");
    const visible = drawer ? getComputedStyle(drawer).visibility !== "hidden" && r.width > 40 && r.x > -r.width : false;
    return {
      hash: location.hash,
      drawerVisible: visible,
      drawerWidth: r?.width ?? 0,
      menuExpanded: menu?.getAttribute("aria-expanded"),
      hits: document.querySelector(".capsule-hits")?.textContent.trim() ?? null,
      badge: document.querySelector(".tab-badge")?.textContent.trim() ?? null,
    };
  });
}

await page.goto(BASE + "/", { waitUntil: "networkidle" });
await page.waitForTimeout(800);
out.push({ step: "root", state: await state() });

// ☰ toggle at 1440
await page.click(".capsule-menu");
await page.waitForTimeout(500);
out.push({ step: "after-menu-click", state: await state() });
await page.screenshot({ path: shotPath("drawer-after-menu") });
await page.click(".capsule-menu");
await page.waitForTimeout(500);
out.push({ step: "after-menu-click2", state: await state() });

// collapse «‹‹»
const coll = page.locator('[aria-label="' + (await page.evaluate(() => document.querySelector(".rail-collapse")?.getAttribute("aria-label"))) + '"]');
await coll.click();
await page.waitForTimeout(500);
out.push({ step: "after-collapse", state: await state() });
await page.screenshot({ path: shotPath("drawer-collapsed") });

// expand again via ☰
await page.click(".capsule-menu");
await page.waitForTimeout(500);
out.push({ step: "after-reexpand", state: await state() });

// capsule search behaviours
const search = page.locator('[aria-label]').filter({ has: page.locator("input") });
const input = page.locator('input[aria-label]').first(); // node search input by aria-label graph.search
const searchSel = await page.evaluate(() => {
  const i = [...document.querySelectorAll("input")].find((x) => (x.getAttribute("aria-label") || "").toLowerCase().includes("узел") || (x.getAttribute("placeholder") || "").toLowerCase().includes("узел"));
  return i ? (i.id ? "#" + i.id : null) || [...document.querySelectorAll("input")].indexOf(i) : null;
});
async function typeQuery(q) {
  const h0 = await page.evaluate(() => {
    const c = document.querySelector("canvas");
    return c ? c.toDataURL().length : 0;
  });
  const inp = page.locator("input").nth(await page.evaluate(() => [...document.querySelectorAll("input")].findIndex((x) => (x.getAttribute("aria-label") || "").match(/узел/i))));
  await inp.fill(q);
  await page.waitForTimeout(900);
  const hits = await page.evaluate(() => document.querySelector(".capsule-hits")?.textContent.trim());
  return { hits, netTail: net.slice(-3).map((n) => `${n.method} ${n.path} → ${n.status}`).join("; ") };
}
out.push({ step: "search-empty", ...(await typeQuery("")) });
out.push({ step: "search-one-char", ...(await typeQuery("а")) });
out.push({ step: "search-script", ...(await typeQuery("<script>alert(1)</script>")) });
out.push({ step: "search-sqli", ...(await typeQuery("' OR 1=1")) });
const hasDialog = await page.evaluate(() => [...document.querySelectorAll("div,p")].some((e) => e.textContent === "alert(1)"));
out.push({ step: "search-script-no-exec", alertTextInDom: hasDialog, dialogCount: await page.evaluate(() => document.querySelectorAll('[role="dialog"]').length) });
await page.screenshot({ path: shotPath("search-sqli") });
// Enter with hits: camera moves, surface unchanged
await typeQuery("энтропия");
const before = await probe(page);
await page.keyboard.press("Enter");
await page.waitForTimeout(800);
const after = await probe(page);
out.push({ step: "search-enter", sameSurface: JSON.stringify(before) === JSON.stringify(after), probe: after });
await page.screenshot({ path: shotPath("search-enter") });
await typeQuery("");

// lesson filters: active identifiability
for (const label of ["Ждут", "Практика", "Все"]) {
  await page.locator(".filters button").filter({ hasText: label }).first().click();
  await page.waitForTimeout(400);
}
const filters = await page.evaluate(() =>
  [...document.querySelectorAll(".filters button")].map((b) => ({
    text: b.textContent.trim(), cls: b.className, pressed: b.getAttribute("aria-pressed"), role: b.getAttribute("role"),
  })));
out.push({ step: "lesson-filters", filters });
await page.screenshot({ path: shotPath("drawer-filters") });

// reviews badge vs queue count
const badge = await state();
const queue = await (await fetch(BASE.replace(":4200", ":8789") + "/v1/reviews/queue")).json().catch(() => null);
out.push({ step: "due-badge", badge: badge.badge, queueLen: Array.isArray(queue) ? queue.length : queue });

// stale banner: kill API while drawer open
const { execSync } = await import("node:child_process");
try { execSync(`kill $(pgrep -f 'src/[d]ev\\.ts')`); } catch {}
await page.waitForTimeout(6000);
const banner = await page.evaluate(() => {
  const b = [...document.querySelectorAll("[role=status],[role=alert],.banner,.state-error,.stale")].map((e) => ({ cls: e.className, text: e.textContent.trim().slice(0, 80) }));
  const rows = document.querySelectorAll(".session-row,.lesson-row,li, [class*=session]").length;
  return { banner: b, rows };
});
out.push({ step: "stale-banner", banner, shot: (await page.screenshot({ path: shotPath("stale-banner") }), "shots/stale-banner.png") });
out.push({ step: "stale-banner-retry-button", has: await page.evaluate(() => [...document.querySelectorAll("button")].some((b) => /повтор/i.test(b.textContent))) });

console.log(JSON.stringify(out, null, 1));
console.log("ERRORS:", errors.join("\n"));
await browser.close();
// NB: API left dead here — restart before next script.
