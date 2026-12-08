// Shared harness for QA probes: network log, console errors, screenshots.
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";

export const BASE = process.env.QA_BASE || "http://127.0.0.1:4200";
mkdirSync(new URL("./shots/", import.meta.url), { recursive: true });

export async function open(opts = {}) {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({
    viewport: opts.viewport ?? { width: 1440, height: 900 },
    ...(opts.locale ? { locale: opts.locale } : {}),
    ...(opts.timezoneId ? { timezoneId: opts.timezoneId } : {}),
    ...(opts.permissions ? { permissions: opts.permissions } : {}),
    ...(opts.reducedMotion ? { reducedMotion: "reduce" } : {}),
  });
  const page = await ctx.newPage();
  const net = [];
  const errors = [];
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (u.pathname.startsWith("/v1") || u.pathname === "/health") {
      net.push({ t: Date.now(), method: r.method(), path: u.pathname + u.search, status: 0 });
    }
  });
  page.on("response", (r) => {
    const u = new URL(r.url());
    const key = u.pathname + u.search;
    for (let i = net.length - 1; i >= 0; i--) {
      if (net[i].path === key && net[i].status === 0) { net[i].status = r.status(); break; }
    }
  });
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
  const shot = async (name) => {
    const p = `shots/${name}.png`;
    await page.screenshot({ path: new URL(p, import.meta.url).pathname });
    return p;
  };
  const netTail = (n = 30) => net.slice(-n).map((e) => `${e.method} ${e.path} → ${e.status || "?"}`).join("\n");
  return { browser, ctx, page, net, errors, shot, netTail };
}

export async function probe(page) {
  return await page.evaluate(() => {
    const dlg = [...document.querySelectorAll('[role="dialog"]')].map((d) => ({
      name: d.getAttribute("aria-label"),
      cls: d.className,
    }));
    const cur = [...document.querySelectorAll('[aria-current="page"]')].map((e) => e.textContent.trim());
    const h1 = document.querySelector("h1")?.textContent.trim() ?? null;
    const press = [...document.querySelectorAll('[aria-pressed]')]
      .filter((e) => e.getAttribute("aria-pressed") === "true")
      .map((e) => (e.getAttribute("aria-label") || e.textContent.trim()).slice(0, 30));
    const expanded = [...document.querySelectorAll('[aria-expanded]')]
      .map((e) => ({ el: (e.getAttribute("aria-label") || e.textContent.trim() || e.className).slice(0, 20), v: e.getAttribute("aria-expanded") }));
    return { hash: location.hash, h1, dialogs: dlg, ariaCurrent: cur, pressed: press, expanded, title: document.title };
  });
}
